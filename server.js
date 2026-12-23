const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const { randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const team = require("./team.json");

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !supabaseKey) {
  throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env");
}
const db = createClient(supabaseUrl, supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const secret = () => randomBytes(24).toString("hex");
const result = (query) =>
  query.then(({ data, error }) => {
    if (error) throw error;
    return data;
  });
const getStaff = (user) =>
  result(
    db
      .from("staff")
      .select("user,salt,hash,open,enabled,break_until")
      .eq("user", user)
      .maybeSingle(),
  );
const getTicket = (token) =>
  result(db.from("tickets").select("*").eq("token", token).maybeSingle());
const queue = (user) =>
  result(
    db
      .from("tickets")
      .select("id,name,phone,started,service_id")
      .eq("user", user)
      .is("closed", null)
      .order("id"),
  );

async function initialize() {
  const dir = process.env.DATA_DIR || path.join(__dirname, "data");
  fs.mkdirSync(dir, { recursive: true });
  for (const { user, minutes } of team) {
    if (!Number.isInteger(minutes) || minutes < 1)
      throw Error("Invalid duration");
    if (await getStaff(user)) continue;
    const password = randomBytes(12).toString("base64url");
    const salt = secret();
    const { error } = await db.from("staff").insert({
      user,
      salt,
      hash: `\\x${scryptSync(password, salt, 64).toString("hex")}`,
      open: true,
    });
    if (error?.code === "23505") continue;
    if (error) throw error;
    fs.appendFileSync(path.join(dir, "accounts.txt"), `${user} ${password}\n`, {
      mode: 0o600,
    });
  }
}
const ready = initialize();

const app = express();
const secure = process.env.NODE_ENV === "production";
app.use(
  require("helmet")({
    strictTransportSecurity: secure,
    contentSecurityPolicy: {
      directives: {
        "upgrade-insecure-requests": secure ? [] : null,
        frameSrc: ["'self'", "https://maps.google.com", "https://www.google.com"],
      },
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
  async (req, res, next) => {
    try {
      await ready;
      next();
    } catch (error) {
      next(error);
    }
  },
);
const route = (handler) => (req, res, next) =>
  Promise.resolve(handler(req, res, next)).catch(next);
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
function estimate(b, rows, count, serviceMinutes = new Map(), breakUntil = null) {
  const now = Date.now();
  const duration = (row) =>
    (serviceMinutes.get(row?.service_id) || b.minutes) * 60000;
  let wait = 0;
  if (count) {
    const elapsed = rows[0]?.started
      ? Math.max(0, now - rows[0].started)
      : 0;
    wait = Math.max(duration(rows[0]) - elapsed, 60000);
    for (let i = 1; i < count; i++) wait += duration(rows[i]);
  }
  if (breakUntil > now) wait += breakUntil - now;
  return { count, wait: Math.ceil(wait / 60000), eta: now + wait };
}
async function state(token) {
  const t = token ? await getTicket(token) : null;
  const serviceRows = await result(
    db.from("services").select("id,name,minutes,price_egp,active,sort_order").eq("active", true).order("sort_order"),
  );
  const serviceMinutes = new Map(serviceRows.map((service) => [service.id, service.minutes]));
  const barbers = await Promise.all(
    team.map(async (b) => {
      const [rows, staff] = await Promise.all([queue(b.user), getStaff(b.user)]);
      let booking = null;
      if (t?.user === b.user) {
        booking = {
          id: t.id,
          barber: b.name,
          status: t.status,
          started: t.started,
          service_id: t.service_id,
          service: serviceRows.find((service) => service.id === t.service_id)?.name || null,
        };
      }
      const available = staff.enabled && staff.open && !(staff.break_until > Date.now());
      if (booking)
        Object.assign(booking, estimate(b, rows, Math.max(0, rows.findIndex((r) => String(r.id) === String(t.id))), serviceMinutes, staff.break_until));
      return { ...b, open: available, rows, booking, break_until: staff.break_until };
    }),
  );
  return {
    booking: barbers.find((b) => b.booking)?.booking || null,
    barbers: barbers.map(({ rows, booking, ...b }) => ({
      ...b,
      ...estimate(b, rows, rows.length, serviceMinutes, b.break_until),
    })),
    services: serviceRows,
  };
}
const ticketToken = (req) => cookie(req, "ticket");

app.get(
  "/api/state",
  route(async (req, res) => res.json(await state(ticketToken(req)))),
);
app.post(
  "/api/book",
  limit(25),
  route(async (req, res) => {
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
    const staff = team.find((b) => b.user === user);
    const account = staff ? await getStaff(user) : null;
    if (!staff || !account?.enabled || !account.open || account.break_until > Date.now())
      return fail(res, "الحلاق مش متاح للحجز دلوقتي");
    const serviceId = req.body?.service_id;
    const selectedService = await result(
      db.from("services").select("id").eq("id", serviceId).eq("active", true).maybeSingle(),
    );
    if (!selectedService) return fail(res, "اختار خدمة متاحة");
    const prior = ticketToken(req) ? await getTicket(ticketToken(req)) : null;
    if (prior?.status === "active") return fail(res, "عندك دور بالفعل");
    const token = secret();
    const { error } = await db.from("tickets").insert({
      user,
      name: name.trim(),
      phone: number,
      token,
      service_id: serviceId,
    });
    if (error?.code === "23505")
      return fail(res, "الرقم ده عنده دور بالفعل", 409);
    if (error) throw error;
    res
      .cookie("ticket", token, { ...opts, maxAge: 7 * 86400000 })
      .json(await state(token));
  }),
);
app.post(
  "/api/cancel",
  route(async (req, res) => {
    const { data, error } = await db
      .from("tickets")
      .update({ closed: Date.now(), status: "cancelled", name: null, phone: null })
      .eq("token", ticketToken(req))
      .eq("id", req.body?.id ?? 0)
      .is("closed", null)
      .is("started", null)
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return fail(res, "الدور اتغير أو الخدمة بدأت");
    res.json(await state(ticketToken(req)));
  }),
);
app.post(
  "/api/login",
  limit(12),
  route(async (req, res) => {
    const { user, password } = req.body || {};
    const a = team.some((b) => b.user === user) ? await getStaff(user) : null;
    const hash = scryptSync(
      typeof password === "string" ? password : "",
      a?.salt || "dummy",
      64,
    );
    let expected = Buffer.alloc(64);
    if (a?.hash) {
      const encoded = String(a.hash).replace(/^\\x/, "");
      expected = Buffer.from(encoded, "hex");
      if (expected.length !== 64) expected = Buffer.alloc(64);
    }
    if (!a?.enabled || !timingSafeEqual(expected, hash))
      return fail(res, "اسم المستخدم أو كلمة السر غلط", 401);
    const token = secret();
    const expires = Date.now() + 12 * 3600000;
    await result(
      db
        .from("sessions")
        .delete()
        .lte("expires", Date.now()),
    );
    if (cookie(req, "session"))
      await result(
        db.from("sessions").delete().eq("token", cookie(req, "session")),
      );
    await result(db.from("sessions").insert({ token, user, expires }));
    res.cookie("session", token, { ...opts, maxAge: 12 * 3600000 }).json({ ok: true });
  }),
);
const authenticate = route(async (req, res, next) => {
    const { data, error } = await db
      .from("sessions")
      .select("user")
      .eq("token", cookie(req, "session"))
      .gt("expires", Date.now())
      .maybeSingle();
    if (error) throw error;
    req.barber = team.find((b) => b.user === data?.user);
    const staff = req.barber ? await getStaff(req.barber.user) : null;
    if (!req.barber || !staff?.enabled) return fail(res, "سجّل دخولك", 401);
    next();
  });
app.use("/api/me", authenticate);
const dashboard = async (b) => {
  const [account, rows] = await Promise.all([getStaff(b.user), queue(b.user)]);
  return { ...b, open: account.open, enabled: account.enabled, break_until: account.break_until, rows };
};
app.get(
  "/api/me",
  route(async (req, res) => res.json(await dashboard(req.barber))),
);
app.post(
  "/api/me/logout",
  route(async (req, res) => {
    if (cookie(req, "session"))
      await result(
        db.from("sessions").delete().eq("token", cookie(req, "session")),
      );
    res.clearCookie("session", opts).json({ ok: true });
  }),
);
app.post(
  "/api/me/action",
  route(async (req, res) => {
    const { action, id } = req.body || {};
    const { user } = req.barber;
    const first = (await queue(user))[0];
    if (action === "open" || action === "pause") {
      const { error } = await db
        .from("staff")
        .update({ open: action === "open" })
        .eq("user", user);
      if (error) throw error;
    } else if (action === "break" || action === "return") {
      if (action === "break") {
        const minutes = [15, 30, 60].includes(Number(req.body.minutes))
          ? Number(req.body.minutes)
          : 15;
        const { error } = await db
          .from("staff")
          .update({ break_until: Date.now() + minutes * 60000 })
          .eq("user", user);
        if (error) throw error;
      } else {
        const { error } = await db
          .from("staff")
          .update({ break_until: null })
          .eq("user", user);
        if (error) throw error;
      }
    } else if (!first || String(first.id) !== String(id)) {
      return fail(res, "الدور اتغير، راجع القائمة", 409);
    } else if (action === "start" && !first.started) {
      const { error } = await db
        .from("tickets")
        .update({ started: Date.now() })
        .eq("id", id);
      if (error) throw error;
    } else if (
      (action === "done" && first.started) ||
      (action === "absent" && !first.started)
    ) {
      const { error } = await db
        .from("tickets")
        .update({
          closed: Date.now(),
          status: action,
          name: null,
          phone: null,
        })
        .eq("id", id);
      if (error) throw error;
    } else return fail(res, "اتأكد من حالة الدور");
    res.json(await dashboard(req.barber));
  }),
);

const adminOnly = (req, res, next) =>
  req.barber?.user === "aseel" ? next() : fail(res, "صلاحية الإدارة مطلوبة", 403);
app.use("/api/admin", authenticate, adminOnly);
function cairoPeriodStart(now, firstOfMonth = false) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en", {
      timeZone: "Africa/Cairo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map(({ type, value }) => [type, value]),
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = firstOfMonth ? 1 : Number(parts.day);
  const utcNoon = Date.UTC(year, month - 1, day, 12);
  const localNoon = Object.fromEntries(
    new Intl.DateTimeFormat("en", {
      timeZone: "Africa/Cairo",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date(utcNoon))
      .map(({ type, value }) => [type, value]),
  );
  const offset =
    Date.UTC(
      Number(localNoon.year),
      Number(localNoon.month) - 1,
      Number(localNoon.day),
      Number(localNoon.hour),
      Number(localNoon.minute),
    ) - utcNoon;
  return Date.UTC(year, month - 1, day) - offset;
}
app.get(
  "/api/admin/overview",
  route(async (req, res) => {
    const now = Date.now();
    const monthStart = cairoPeriodStart(new Date(now), true);
    const todayStart = cairoPeriodStart(new Date(now));
    const [active, closed, staffRows, services] = await Promise.all([
      result(
        db
          .from("tickets")
          .select("id,user,name,phone,started,service_id")
          .is("closed", null)
          .order("id"),
      ),
      result(
        db
          .from("tickets")
          .select("user,status,closed")
          .gte("closed", monthStart)
          .not("closed", "is", null),
      ),
      result(db.from("staff").select("user,open,enabled,break_until")),
      result(
        db
          .from("services")
          .select("id,name,minutes,price_egp,active,sort_order")
          .order("sort_order"),
      ),
    ]);
    const serviceMinutes = new Map(services.map((service) => [service.id, service.minutes]));
    const barbers = team.map((barber) => {
      const account = staffRows.find((row) => row.user === barber.user);
      const rows = active.filter((row) => row.user === barber.user);
      const done = closed.filter((row) => row.user === barber.user && row.status === "done");
      return {
        ...barber,
        enabled: account?.enabled ?? false,
        open: account?.open ?? false,
        break_until: account?.break_until ?? null,
        count: rows.length,
        rows,
        todayDone: done.filter((row) => row.closed >= todayStart).length,
        monthDone: done.length,
        ...estimate(barber, rows, rows.length, serviceMinutes, account?.break_until),
      };
    });
    res.json({ barbers, services });
  }),
);
app.post(
  "/api/admin/staff",
  route(async (req, res) => {
    const { user, action } = req.body || {};
    if (!team.some((barber) => barber.user === user))
      return fail(res, "حساب غير معروف");
    if (user === "aseel" && action === "disable")
      return fail(res, "ما ينفعش تعطّل حساب الإدارة");
    if (action === "enable" || action === "disable") {
      const { error } = await db
        .from("staff")
        .update({ enabled: action === "enable" })
        .eq("user", user);
      if (error) throw error;
      if (action === "disable")
        await result(db.from("sessions").delete().eq("user", user));
    } else if (action === "open" || action === "pause") {
      const { error } = await db
        .from("staff")
        .update({ open: action === "open" })
        .eq("user", user);
      if (error) throw error;
    } else if (action === "break" || action === "return") {
      const minutes = Number.isInteger(req.body?.minutes) && req.body.minutes >= 5 && req.body.minutes <= 180
        ? req.body.minutes
        : 15;
      const { error } = await db
        .from("staff")
        .update({ break_until: action === "break" ? Date.now() + minutes * 60000 : null })
        .eq("user", user);
      if (error) throw error;
    } else if (action === "reset-password") {
      const password = randomBytes(12).toString("base64url");
      const salt = secret();
      const { error } = await db
        .from("staff")
        .update({ salt, hash: `\\x${scryptSync(password, salt, 64).toString("hex")}` })
        .eq("user", user);
      if (error) throw error;
      const dir = process.env.DATA_DIR || path.join(__dirname, "data");
      fs.appendFileSync(path.join(dir, "accounts.txt"), `${user} ${password}\n`, { mode: 0o600 });
      return res.json({ ok: true, temporaryPassword: password });
    } else return fail(res, "إجراء غير معروف");
    res.json({ ok: true });
  }),
);
app.post(
  "/api/admin/services",
  route(async (req, res) => {
    const { id } = req.body || {};
    const minutes = Number(req.body?.minutes);
    const price = req.body?.price_egp;
    if (!id || !Number.isInteger(minutes) || minutes < 1 || minutes > 240)
      return fail(res, "اكتب مدة صحيحة من دقيقة إلى 240 دقيقة");
    if (
      price !== null &&
      price !== "" &&
      (!Number.isInteger(Number(price)) || Number(price) < 0)
    )
      return fail(res, "اكتب سعر صحيح أو اتركه فارغًا");
    const { error } = await db
      .from("services")
      .update({
        minutes,
        price_egp: price === null || price === "" ? null : Number(price),
      })
      .eq("id", id);
    if (error) throw error;
    res.json({ ok: true });
  }),
);
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error("Request failed:", err.message || err);
  fail(res, "تعذر تنفيذ الطلب", err.status || 500);
});
if (require.main === module)
  app.listen(process.env.PORT || 3000, () =>
    console.log("Salon ready. Supabase is the configured database."),
  );
module.exports = app;
