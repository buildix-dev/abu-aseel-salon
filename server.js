const express = require("express");
const { DatabaseSync } = require("node:sqlite");
const { randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const team = require("./team.json");
const dir = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(dir, { recursive: true });
const db = new DatabaseSync(path.join(dir, "salon.sqlite"));
db.exec(`
 PRAGMA journal_mode=WAL;
 PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS staff(user TEXT PRIMARY KEY,salt TEXT,hash BLOB,open INTEGER DEFAULT 1);
 CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS tickets(id INTEGER PRIMARY KEY AUTOINCREMENT,user TEXT,name TEXT,phone TEXT,token TEXT UNIQUE,started INTEGER,closed INTEGER,status TEXT DEFAULT 'active');
 CREATE UNIQUE INDEX IF NOT EXISTS one_phone ON tickets(phone) WHERE closed IS NULL;
 CREATE INDEX IF NOT EXISTS queue ON tickets(user,id) WHERE closed IS NULL;
`);
const one = (sql, ...args) => db.prepare(sql).get(...args);
const run = (sql, ...args) => db.prepare(sql).run(...args);
const secret = () => randomBytes(24).toString("hex");
const account = (user) => one("SELECT * FROM staff WHERE user=?", user);
for (const { user, minutes } of team) {
  if (!Number.isInteger(minutes) || minutes < 1)
    throw Error("Invalid duration");
  if (account(user)) continue;
  const password = randomBytes(12).toString("base64url"),
    salt = secret();
  fs.appendFileSync(
    path.join(dir, "accounts.txt"),
    user + " " + password + "\n",
    { mode: 0o600 },
  );
  run(
    "INSERT INTO staff(user,salt,hash) VALUES(?,?,?)",
    user,
    salt,
    scryptSync(password, salt, 64),
  );
}
const app = express();
const secure = process.env.NODE_ENV === "production";
app.use(
  require("helmet")({
    strictTransportSecurity: secure,
    contentSecurityPolicy: {
      directives: { "upgrade-insecure-requests": secure ? [] : null },
    },
  }),
);
app.use(express.static(path.join(__dirname, "public")));
for (const [url, file] of Object.entries({
  "/icons.js": "lucide/dist/umd/lucide.min.js",
  "/cairo.woff2":
    "@fontsource-variable/cairo/files/cairo-arabic-wght-normal.woff2",
  "/latin.woff2": "@fontsource/oswald/files/oswald-latin-500-normal.woff2",
}))
  app.get(url, (_, res) =>
    res.sendFile(path.join(__dirname, "node_modules", file)),
  );
const fail = (res, error, status = 400) => res.status(status).json({ error });
app.use(
  "/api",
  (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.method === "POST" && !req.is("application/json"))
      return fail(res, "طلب غير صالح");
    next();
  },
  express.json({ limit: "4kb" }),
);
const limit = (n) =>
  require("express-rate-limit").rateLimit({
    windowMs: 600000,
    limit: n,
    message: { error: "محاولات كتير، جرّب كمان شوية" },
  });
const cookie = (req, key) =>
  req.headers.cookie
    ?.split(/; */)
    .find((v) => v.startsWith(key + "="))
    ?.slice(key.length + 1) || "";
const opts = { httpOnly: true, secure, sameSite: "lax", path: "/api" };
const queue = (user) =>
  db
    .prepare(
      "SELECT id,name,phone,started FROM tickets WHERE user=? AND closed IS NULL ORDER BY id",
    )
    .all(user);
function estimate(b, rows, count) {
  const now = Date.now(),
    duration = b.minutes * 60000;
  const elapsed = rows[0]?.started ? Math.max(0, now - rows[0].started) : 0;
  const wait = count
    ? Math.max(duration - elapsed, 60000) + (count - 1) * duration
    : 0;
  return { count, wait: Math.ceil(wait / 60000), eta: now + wait };
}
const ticket = (req) =>
  one("SELECT * FROM tickets WHERE token=?", cookie(req, "ticket"));
function state(token) {
  const t = one("SELECT * FROM tickets WHERE token=?", token);
  let booking = null;
  const barbers = team.map((b) => {
    const rows = queue(b.user);
    if (t?.user === b.user)
      booking = {
        id: t.id,
        barber: b.name,
        status: t.status,
        started: t.started,
        ...estimate(
          b,
          rows,
          Math.max(
            0,
            rows.findIndex((r) => r.id === t.id),
          ),
        ),
      };
    return {
      ...b,
      open: account(b.user).open,
      ...estimate(b, rows, rows.length),
    };
  });
  return { booking, barbers };
}
app.get("/api/state", (req, res) => res.json(state(cookie(req, "ticket"))));
app.post("/api/book", limit(25), (req, res) => {
  const { user, name, phone } = req.body || {};
  if (
    typeof name !== "string" ||
    !/^\p{L}[\p{L}\p{M} .'-]{1,59}$/u.test(name.trim())
  )
    return fail(res, "اكتب اسمك بحرفين على الأقل");
  if (typeof phone !== "string") return fail(res, "راجع رقم الموبايل");
  const number = phone
    .replace(/[٠-٩]/g, (c) => c.charCodeAt(0) - 1632)
    .replace(/[ -]/g, "")
    .replace(/^\+?20/, "0");
  if (!/^01[0125]\d{8}$/.test(number))
    return fail(res, "اكتب رقم موبايل مصري صحيح من ١١ رقم");
  if (!team.some((b) => b.user === user) || !account(user).open)
    return fail(res, "الحلاق مش متاح للحجز دلوقتي");
  if (ticket(req)?.status === "active") return fail(res, "عندك دور بالفعل");
  const token = secret();
  if (
    !run(
      "INSERT OR IGNORE INTO tickets(user,name,phone,token) VALUES(?,?,?,?)",
      user,
      name.trim(),
      number,
      token,
    ).changes
  )
    return fail(res, "الرقم ده عنده دور بالفعل", 409);
  res
    .cookie("ticket", token, { ...opts, maxAge: 7 * 86400000 })
    .json(state(token));
});
app.post("/api/cancel", (req, res) => {
  const token = cookie(req, "ticket");
  if (
    !run(
      "UPDATE tickets SET closed=?,status='cancelled',name=NULL,phone=NULL WHERE token=? AND id=? AND closed IS NULL AND started IS NULL",
      Date.now(),
      token,
      req.body?.id ?? 0,
    ).changes
  )
    return fail(res, "الدور اتغير أو الخدمة بدأت");
  res.json(state(token));
});
app.post("/api/login", limit(12), (req, res) => {
  const { user, password } = req.body || {};
  const a = team.some((b) => b.user === user) && account(user);
  const hash = scryptSync(
    typeof password === "string" ? password : "",
    a?.salt || "dummy",
    64,
  );
  if (!a || !timingSafeEqual(a.hash, hash))
    return fail(res, "اسم المستخدم أو كلمة السر غلط", 401);
  const token = secret(),
    maxAge = 12 * 3600000;
  run(
    "DELETE FROM sessions WHERE expires<=? OR token=?",
    Date.now(),
    cookie(req, "session"),
  );
  run("INSERT INTO sessions VALUES(?,?,?)", token, user, Date.now() + maxAge);
  res.cookie("session", token, { ...opts, maxAge }).json({ ok: true });
});
app.use("/api/me", (req, res, next) => {
  const s = one(
    "SELECT user FROM sessions WHERE token=? AND expires>?",
    cookie(req, "session"),
    Date.now(),
  );
  req.barber = team.find((b) => b.user === s?.user);
  if (!req.barber) return fail(res, "سجّل دخولك", 401);
  next();
});
const dashboard = (b) => ({
  ...b,
  open: account(b.user).open,
  rows: queue(b.user),
});
app.get("/api/me", (req, res) => res.json(dashboard(req.barber)));
app.post("/api/me/logout", (req, res) => {
  run("DELETE FROM sessions WHERE token=?", cookie(req, "session"));
  res.clearCookie("session", opts).json({ ok: true });
});
app.post("/api/me/action", (req, res) => {
  const { action, id } = req.body || {},
    { user } = req.barber;
  const first = queue(user)[0];
  if (action === "open" || action === "pause")
    run(
      "UPDATE staff SET open=? WHERE user=?",
      Number(action === "open"),
      user,
    );
  else if (!first || first.id !== id)
    return fail(res, "الدور اتغير، راجع القائمة", 409);
  else if (action === "start" && !first.started)
    run("UPDATE tickets SET started=? WHERE id=?", Date.now(), id);
  else if (
    (action === "done" && first.started) ||
    (action === "absent" && !first.started)
  )
    run(
      "UPDATE tickets SET closed=?,status=?,name=NULL,phone=NULL WHERE id=?",
      Date.now(),
      action,
      id,
    );
  else return fail(res, "اتأكد من حالة الدور");
  res.json(dashboard(req.barber));
});
app.locals.db = db;
app.use((err, req, res, next) =>
  fail(res, "تعذر تنفيذ الطلب", err.status || 500),
);
if (require.main === module)
  app.listen(process.env.PORT || 3000, () =>
    console.log("Salon ready. Local credentials in data/accounts.txt"),
  );
module.exports = app;
