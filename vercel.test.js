const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const express = require("express");
const team = require("./team.json");

test("Vercel instances share queue changes without exposing tickets in CDN responses", async (t) => {
  const { tables, calls } = await require("./test-support/supabase")(t);
  process.env.VERCEL = "1";
  process.env.DATA_DIR = __filename; // A write here would fail, just like a read-only deployment.
  for (const { user } of team) tables.staff.push({ user, enabled: true, open: true, break_until: null });
  async function instance() {
    delete require.cache[require.resolve("./server")];
    const app = express();
    app.use(require("./server"));
    app.use(express.static("public", { index: false }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    return "http://127.0.0.1:" + server.address().port;
  }
  const first = await instance();
  const second = await instance();
  const home = await fetch(first + "/");
  assert.equal(home.status, 200);
  assert.match(await home.text(), /id="reserve"/);
  for (const file of Object.keys(require("./assets"))) {
    const resource = await fetch(first + "/" + file);
    assert.equal(resource.status, 200);
    assert.match(resource.headers.get("cache-control"), /s-maxage=86400/);
    assert.ok((await resource.arrayBuffer()).byteLength > 0);
  }
  const revision = async (base) => {
    const response = await fetch(base + "/api/updates");
    assert.match(response.headers.get("cache-control"), /s-maxage=4/);
    const signal = await response.json();
    assert.deepEqual(Object.keys(signal), ["version"]);
    return signal.version;
  };
  const before = await revision(first);
  assert.equal(await revision(second), before);
  const cached = calls.length;
  const getState = (version, cookie = "") => fetch(first + "/api/state", {
    headers: { "X-Queue-Version": version, cookie },
  });
  assert.equal((await (await getState(before)).json()).booking, null);
  assert.equal(calls.length, cached);
  const book = await fetch(second + "/api/book", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "192.0.2.1" },
    body: JSON.stringify({ name: "أحمد", user: "fastest", phone: "01012345678", service_id: "beard" }),
  });
  assert.equal(book.status, 200);
  assert.match(book.headers.get("set-cookie"), /HttpOnly; Secure/);
  const cookie = book.headers.get("set-cookie").split(";")[0];
  const staleSignal = await (await getState(before, cookie)).json();
  assert.equal(staleSignal.barbers[0].count, 1);
  const after = await revision(second);
  assert.notEqual(after, before);
  const state = await getState(after, cookie);
  assert.equal(state.headers.get("cache-control"), "no-store");
  const ticket = (await state.json()).booking;
  assert.equal(ticket.count, 0);
  assert.equal((await (await getState(after)).json()).booking, null);
  const arrived = await fetch(second + "/api/arrive", {
    method: "POST", headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ id: ticket.id }),
  });
  assert.equal(arrived.status, 200);
  assert.notEqual(await revision(first), after);
  assert.ok(!calls.some(([method, table]) => method !== "GET" && table === "staff"));
  if (!process.env.BROWSER_TEST) return;
  const browser = await require("playwright").chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: {width: 390, height: 844} });
  page.setDefaultTimeout(12000);
  await page.route("https://**/*", route => route.abort());
  await page.goto(first + "/#book");
  await page.getByText("أقل انتظار مع " + team[1].name).waitFor();
  assert.equal(await page.evaluate(() => [...document.images].every(i => i.naturalWidth > 0 || !i.src)), true);
  const cancelled = await fetch(second + "/api/cancel", {
    method: "POST", headers: { cookie, "Content-Type": "application/json" },
    body: JSON.stringify({ id: ticket.id }),
  });
  assert.equal(cancelled.status, 200);
  await page.getByText("أقل انتظار مع " + team[0].name).waitFor();
});
