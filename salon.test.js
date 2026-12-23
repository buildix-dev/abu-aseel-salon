const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const team = require("./team.json");
const [a, b] = team;
test("Independent queues, ticket privacy, timing and staff controls", async (t) => {
  const dir = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "salon-test-"),
  );
  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = "test";
  const app = require("./server");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    app.locals.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await require("node:events").once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const accounts = Object.fromEntries(
    fs
      .readFileSync(path.join(dir, "accounts.txt"), "utf8")
      .trim()
      .split("\n")
      .map((l) => l.split(" ")),
  );
  function client() {
    let cookie = "";
    return async (route, body, code = 200) => {
      const r = await fetch(url + "/api/" + route, {
        headers: { cookie, "content-type": "application/json" },
        method: body ? "POST" : "GET",
        body: body ? JSON.stringify(body) : undefined,
      });
      if (r.headers.get("set-cookie"))
        cookie = r.headers.get("set-cookie").split(";")[0];
      assert.equal(r.status, code, route);
      return r.json();
    };
  }
  const x = client(),
    y = client(),
    staff = client(),
    other = client();
  const params = { name: "محمد", phone: "01012345678", user: a.user };
  await staff("me", null, 401);
  await staff("login", { user: a.user, password: "wrong" }, 401);
  await staff("login", { user: a.user, password: accounts[a.user] });
  await other("login", { user: b.user, password: accounts[b.user] });
  await x("book", { ...params, phone: "010" }, 400);
  const first = (await x("book", params)).booking;
  assert.equal(first.count, 0);
  await y("book", { ...params, user: b.user, phone: "+201012345678" }, 409);
  const second = (await y("book", { ...params, phone: "٠١٢٣٤٥٦٧٨٩٠" })).booking;
  assert.equal(second.wait, a.minutes);
  assert.equal(second.count, 1);
  assert.equal((await other("me")).rows.length, 0);
  assert.ok(!JSON.stringify(await client()("state")).includes(params.phone));
  await other("me/action", { action: "start", id: first.id }, 409);
  await staff("me/action", { action: "start", id: first.id });
  await x("cancel", { id: first.id }, 400);
  app.locals.db
    .prepare("UPDATE tickets SET started=started-60000 WHERE id=?")
    .run(first.id);
  assert.equal((await y("state")).booking.wait, Math.max(1, a.minutes - 1));
  await staff("me/action", { action: "done", id: first.id });
  await staff("me/action", { action: "done", id: first.id }, 409);
  assert.equal((await y("state")).booking.count, 0);
  await y("cancel", { id: second.id });
  await staff("me/action", { action: "pause" });
  await x("book", params, 400);
  await staff("me/action", { action: "open" });
  const third = (await x("book", params)).booking;
  await staff("me/action", { action: "absent", id: third.id });
  await staff("me/logout", {});
  await staff("me", null, 401);
  if (!process.env.BROWSER_TEST) return;
  await t.test(
    "Booking from mobile and desktop, automatic promotion and reload",
    async () => {
      const browser = await chromium.launch({ channel: "chrome" });
      try {
        const pages = await Promise.all(
          [390, 1440, 375].map((width) =>
            browser.newPage({
              viewport: { width, height: 844 },
              reducedMotion: "reduce",
            }),
          ),
        );
        const [first, second, barber] = pages;
        for (const p of pages) {
          p.setDefaultTimeout(10000);
          await p.goto(url + (p === barber ? "/staff.html" : "/"));
          assert.equal(
            await p.evaluate(() => document.body.scrollWidth <= innerWidth),
            true,
          );
        }
        for (const [index, p] of [first, second].entries()) {
          await p.locator(".person").first().click();
          await p.fill("[name=name]", index ? "عمرو" : "أمير");
          await p.fill("[name=phone]", "0101234567" + index);
          await p.click("#reserve button");
          await p.waitForSelector("#details");
        }
        await second.reload();
        await second
          .getByText(/قدامك 1/)
          .first()
          .waitFor();
        await barber.fill("[name=user]", a.user);
        await barber.fill("[name=password]", accounts[a.user]);
        await barber.click("#login button");
        await barber.getByText("ابدأ الحلاقة").click();
        await barber.getByText("خلصت").click();
        await second
          .locator("#details")
          .filter({ hasText: "دورك دلوقتي" })
          .waitFor();
        await first.getByText(/نعيماً/).waitFor();
        assert.equal(await barber.locator(".row").count(), 1);
      } finally {
        await browser.close();
      }
    },
  );
});
