const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");
const team = require("./team.json");
const [a, b] = team;
test("Independent queues, ticket privacy, timing and staff controls", async (t) => {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "salon-test-"));
  process.env.DATA_DIR = dir;
  process.env.NODE_ENV = "test";
  const { tables, calls } = await require("./test-support/supabase")(t);
  const app = require("./server");
  const server = app.listen(0, "127.0.0.1");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await require("node:events").once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  const abort = new AbortController();
  const events = await fetch(url + "/api/events", { signal: abort.signal });
  t.after(() => abort.abort());
  const stream = events.body.getReader();
  const message = async () => new TextDecoder().decode((await stream.read()).value);
  assert.match(await message(), /data: 0/);
  calls.length = 0;
  const burst = () => Promise.all(Array.from({ length: 100 }, () => client()("state")));
  const visitors = await burst();
  assert.equal(calls.length, 4);
  assert.ok(visitors.every((s) => s.fastest === a.user && !s.booking));
  await burst();
  assert.equal(calls.length, 4);
  t.diagnostic("100 anonymous visitors: 4 database reads cold, 0 extra reads warm");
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
      if (r.headers.get("set-cookie")) cookie = r.headers.get("set-cookie").split(";")[0];
      assert.equal(r.status, code, route);
      return r.json();
    };
  }
  const x = client(),
    y = client(),
    staff = client(),
    other = client();
  const params = { name: "محمد", phone: "01012345678", user: a.user, service_id: "haircut" };
  await staff("me", null, 401);
  await staff("login", { user: a.user, password: "wrong" }, 401);
  await staff("login", { user: a.login, password: accounts[a.user] });
  await other("login", { user: b.user, password: accounts[b.user] });
  assert.equal((await staff("me")).isAdmin, true);
  assert.equal((await other("me")).isAdmin, false);
  await other("admin/overview", null, 403);
  await x("book", { ...params, phone: "010" }, 400);
  const first = (await x("book", params)).booking;
  assert.equal(first.count, 0);
  assert.match(await message(), /^data: 1\n\n$/);
  const before = calls.length;
  const wave = await burst();
  assert.equal(calls.length, before); // already primed by the booking response
  assert.ok(wave.every((s) => s.fastest === b.user && !s.booking));
  assert.equal((await x("arrive", { id: first.id })).booking.arrived, true);
  await y("arrive", { id: first.id }, 409);
  await x("book", { ...params, phone: "01098765432" }, 400);
  assert.equal((await staff("me")).rows[0].status, "arrived");
  await staff("me/action", { action: "break", minutes: 15 });
  assert.equal((await x("state")).booking.wait, 15);
  await staff("me/action", { action: "return" });
  await y("book", { ...params, user: b.user, phone: "+201012345678" }, 409);
  const second = (await y("book", { ...params, phone: "٠١٢٣٤٥٦٧٨٩٠" })).booking;
  assert.equal(second.wait, a.minutes);
  assert.equal(second.count, 1);
  assert.equal((await other("me")).rows.length, 0);
  assert.ok(!JSON.stringify(await client()("state")).includes(params.phone));
  await other("me/action", { action: "start", id: first.id }, 409);
  await staff("me/action", { action: "start", id: first.id });
  await x("cancel", { id: first.id }, 400);
  tables.tickets[0].started -= 60000;
  await other("me/action", { action: "open" });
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
  await x("me/walk-in", { name: "سامي", service_id: "haircut" }, 401);
  const walk = (await staff("me/walk-in", { user: b.user, name: "سامي", service_id: "beard" })).rows[0];
  assert.equal(walk.status, "arrived");
  assert.equal(walk.phone, null);
  const next = await y("state");
  assert.equal(next.barbers[0].wait, 10);
  await y("book", { ...params, user: "fastest", suggested: a.user }, 409);
  const smart = (await y("book", { ...params, user: "fastest", suggested: b.user })).booking;
  assert.equal(smart.barber, b.name);
  await y("cancel", { id: smart.id });
  await staff("me/action", { action: "start", id: walk.id });
  await staff("me/action", { action: "done", id: walk.id });
  await t.test("Reset passwords are shown once and never appended to the initial accounts file", async () => {
    const file = path.join(dir, "accounts.txt");
    const initialSize = fs.statSync(file).size;
    const reset = await staff("admin/staff", { action: "reset-password", user: b.user });
    assert.ok(reset.temporaryPassword);
    assert.equal(fs.statSync(file).size, initialSize);
    await other("me", null, 401);
    await other("login", { user: b.login, password: reset.temporaryPassword });
  });
  await staff("me/logout", {});
  await staff("me", null, 401);
  if (!process.env.BROWSER_TEST) return;
  await t.test("Booking from mobile and desktop, automatic promotion and reload", async () => {
    const browser = await chromium.launch({ channel: "chrome" });
    try {
      const pages = await Promise.all(
        [390, 1440, 375].map(async (width) =>
          (
            await browser.newContext({
              viewport: { width, height: 844 },
              reducedMotion: "reduce",
            })
          ).newPage(),
        ),
      );
      const [first, second, barber] = pages;
      const fallback = await browser.newPage({ viewport: { width: 360, height: 760 } });
      await fallback.clock.install();
      await fallback.route("**/api/events", (route) => route.abort());
      await fallback.goto(url + "/#book");
      await fallback.waitForSelector("#pick-name");
      assert.match(await fallback.innerText("#pick-name"), new RegExp(a.name));
      for (const p of pages) {
        p.setDefaultTimeout(10000);
        await p.goto(url + (p === barber ? "/staff.html" : "/"));
        assert.equal(await p.evaluate(() => document.body.scrollWidth <= innerWidth), true);
      }
      for (const [index, p] of [first, second].entries()) {
        await p.locator(".person").first().click();
        await p.fill("[name=name]", index ? "عمرو" : "أمير");
        await p.fill("[name=phone]", "0101234567" + index);
        await p.selectOption("#service-choice", "haircut");
        await p.click("#reserve button");
        await p.waitForSelector("#details");
      }
      await second.reload();
      await fallback.clock.fastForward(16000);
      await fallback.getByText("أقل انتظار مع " + b.name).waitFor({ timeout: 3000 });
      await fallback.close();
      await second.waitForSelector("#arrive");
      await second.click("#arrive");
      await second.waitForSelector("#arrival-state:not(:empty)");
      await second
        .getByText(/قدامك 1/)
        .first()
        .waitFor();
      await barber.fill("[name=user]", a.login);
      await barber.fill("[name=password]", accounts[a.user]);
      await barber.click("#login button");
      await barber.waitForURL(url + "/admin.html");
      await barber.waitForSelector(".barber-card");
      await barber.getByText("لوحة الحلاق", { exact: true }).click();
      await barber.waitForSelector(".present");
      await barber.waitForSelector("#back-to-admin");
      const admin = await barber.context().newPage();
      await admin.goto(url + "/admin.html");
      await admin.waitForSelector(".queue-item");
      const price = admin.locator("[name=price_egp]").first();
      await price.fill("125");
      await barber.click("#walk-in summary");
      await barber.fill("#walk-form [name=name]", "محمود");
      await barber.selectOption("#walk-service", "beard");
      await barber.click("#walk-form button");
      await barber.getByText("تهذيب الدقن").last().waitFor();
      await admin.locator(".queue-item").filter({ hasText: "محمود" }).waitFor({ timeout: 4000 });
      assert.equal(await price.inputValue(), "125");
      await barber.click("#break-toggle");
      await first.getByText("الحلاق في استراحة").waitFor();
      await barber.click("#break-toggle");
      await first.getByText(/دورك دلوقتي/).waitFor();
      await barber.getByText("ابدأ الحلاقة").click();
      await barber.getByText("خلصت").click();
      await second.locator("#details").filter({ hasText: "دورك دلوقتي" }).waitFor();
      await first.getByText(/نعيماً/).waitFor();
      assert.equal(await barber.locator(".row").count(), 2);
      for (const p of pages) assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    } finally {
      await browser.close();
    }
  });
});

test("Wait estimates learn per service, keep a floor and respect breaks", () => {
  const { recentDurations, estimate, fastest } = require("./queue");
  const services = new Map([
    ["haircut", 30],
    ["beard", 10],
  ]);
  const samples = [19, 20, 18, 22, 21, 500].map((minutes) => ({
    user: a.user,
    service_id: "haircut",
    started: 1,
    closed: minutes * 60000 + 1,
  }));
  const learned = recentDurations(samples, services);
  const rows = [{ service_id: "haircut" }, { service_id: "beard" }];
  assert.equal(estimate(a, rows, 2, services, null, learned).wait, 30);
  assert.equal(estimate(b, rows, 2, services, null, learned).wait, 40);
  rows[0].started = Date.now() - 60 * 60000;
  assert.equal(estimate(a, rows, 2, services, null, learned).wait, 11);
  assert.equal(
    fastest([
      { user: "off", open: false, eta: 0 },
      { user: "long", open: true, eta: 900, count: 1 },
      { user: "short", open: true, eta: 800, count: 2 },
    ]),
    "short",
  );
  assert.equal(fastest([]), null);
});
