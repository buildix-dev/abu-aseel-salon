const express = require("express");
const { createClient } = require("@supabase/supabase-js");
const { createHash, randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { estimate, fastest, recentDurations } = require("./queue");
const team = require("./team.json");
const onVercel = process.env.VERCEL === "1";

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
const getStaff = (user, fields = "user,open,enabled,break_until") =>
  result(
    db
      .from("staff")
      .select(fields)
      .eq("user", user)
      .maybeSingle(),
  );
const getTicket = (token) =>
  result(db.from("tickets").select("id,user,status,started,service_id").eq("token", token).maybeSingle());
const queue = (user) =>
  result(
    db
      .from("tickets")
      .select("id,name,phone,started,service_id,status")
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
    if (await getStaff(user, "user")) continue;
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
// Provision staff once from a trusted local machine, never from a serverless request.
const ready = onVercel ? Promise.resolve() : initialize();

const app = express();
const secure = onVercel || process.env.NODE_ENV === "production";
if (onVercel) app.set("trust proxy", 1);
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
// Vercel serves individual assets directly but routes the bare domain to Express.
app.get("/", (_, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
if (!onVercel) app.use(express.static(path.join(__dirname, "public")));
// The Git integration can collect public/ before the build copies these assets.
for (const [url, file] of Object.entries(require("./assets"))) {
  app.get("/" + url, (_, res) => res.sendFile(file, {
    headers: { "Cache-Control": "public, max-age=3600, s-maxage=86400" },
  }));
}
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
// Each process shares one in-flight public read. Ticket ownership is always checked separately.
let snapshot, history, revision = 0;
const listeners = new Set();
function changed() {
  snapshot = null;
  revision++;
  for (const client of listeners) client.write("data: " + revision + "\n\n");
}
app.get("/api/events", (req, res) => {
  if (onVercel) return res.sendStatus(204);
  res.set({
    "Content-Type": "text/event-stream",
    "X-Accel-Buffering": "no",
    "Cache-Control": "no-store, no-transform",
  });
  res.write("retry: 5000\ndata: " + revision + "\n\n");
  listeners.add(res);
  const heartbeat = setInterval(() => res.write(": keepalive\n\n"), 25000);
  res.on("close", () => {
    clearInterval(heartbeat);
    listeners.delete(res);
  });
});

function serviceHistory() {
  if (!history || history.until <= Date.now()) {
    history = {
      until: Date.now() + 300000,
      rows: result(db.from("tickets").select("user,service_id,started,closed")
        .eq("status", "done").order("closed", { ascending: false }).limit(300))
        .catch((err) => {
          console.warn("Duration history unavailable:", err.message);
          return [];
        }),
    };
  }
  return history.rows;
}
const servicesQuery = () => result(db.from("services")
  .select("id,name,minutes,price_egp,active,sort_order").order("sort_order"));

async function readQueues() {
  const [services, staff, active, completed] = await Promise.all([
    servicesQuery(),
    result(db.from("staff").select("user,enabled,open,break_until").order("user")),
    result(db.from("tickets").select("id,user,started,service_id,status").is("closed", null).order("id")),
    serviceHistory(),
  ]);
  const minutes = new Map(services.map(s => [s.id, s.minutes]));
  const version = createHash("sha256").update(JSON.stringify([services, staff, active])).digest("hex");
  return { services, staff, active, minutes, version, durations: recentDurations(completed, minutes) };
}
function queues(expectedVersion) {
  if (!snapshot || snapshot.until <= Date.now() ||
      (onVercel && (!expectedVersion || snapshot.key !== expectedVersion))) {
    const data = readQueues();
    snapshot = { key: expectedVersion, until: Date.now() + 30000, data };
    data.then(
      ({ version }) => { if (snapshot?.data === data) snapshot.key = version; },
      () => { if (snapshot?.data === data) snapshot = null; },
    );
  }
  return snapshot.data;
}

// This CDN response is identical for every visitor. It never reads cookies or customer details.
app.get("/api/updates", route(async (_, res) => {
  if (!onVercel) return res.json({ stream: true });
  const { version } = await queues();
  res.set("Cache-Control", "public, max-age=0, s-maxage=4, must-revalidate");
  res.json({ version });
}));

async function state(token, expectedVersion) {
  const version = revision;
  const [{ services, staff, active, minutes, durations }, t] = await Promise.all([
    queues(expectedVersion), token ? getTicket(token) : null,
  ]);
  if (version !== revision) return state(token);
  // A cached signal can predate a booking just created on another instance.
  if (onVercel && expectedVersion && t && ["active", "arrived"].includes(t.status)
      && !active.some(row => row.id === t.id)) return state(token);
  const now = Date.now();
  let booking = null;
  const barbers = team.map((b) => {
    const account = staff.find(row => row.user === b.user);
    const rows = active.filter(row => row.user === b.user);
    const breakUntil = account?.break_until;
    const open = !!(account?.enabled && account.open && !(breakUntil > now));
    const timing = count => estimate(b, rows, count, minutes, breakUntil, durations, now);
    if (t?.user === b.user) {
      booking = {
        id: t.id, barber: b.name, user: b.user,
        status: t.status === "arrived" ? "active" : t.status,
        arrived: t.status === "arrived" || !!t.started,
        started: t.started, service_id: t.service_id,
        service: services.find(s => s.id === t.service_id)?.name || null,
        ...timing(Math.max(0, rows.findIndex(r => String(r.id) === String(t.id)))),
      };
    }
    const { login, ...profile } = b;
    return { ...profile, open, break_until: breakUntil, ...timing(rows.length) };
  });
  return {
    now, booking, barbers, fastest: fastest(barbers),
    services: services.filter(s => s.active),
  };
}
const ticketToken = (req) => cookie(req, "ticket");

app.get(
  "/api/state",
  route(async (req, res) => res.json(await state(ticketToken(req), req.get("X-Queue-Version")))),
);
const validName = name => typeof name === "string" && /^\p{L}[\p{L}\p{M} .'-]{1,59}$/u.test(name.trim());
function normalizePhone(phone) {
  if (typeof phone !== "string") return null;
  const number = phone.replace(/[٠-٩]/g, c => c.charCodeAt(0) - 1632)
    .replace(/[ -]/g, "").replace(/^\+?20/, "0");
  return /^01[0125]\d{8}$/.test(number) ? number : null;
}

// Serialize within each process. Supabase enforces one active ticket per phone across processes.
let pendingBooking = Promise.resolve();
function enqueue(req, res, walkIn = false) {
  const task = pendingBooking.then(async () => {
    const { name, phone, service_id, user, suggested } = req.body || {};
    if (!validName(name)) return fail(res, "اكتب اسمك بحرفين على الأقل");
    const number = normalizePhone(phone);
    if (!number && !(walkIn && !phone))
      return fail(res, "اكتب رقم موبايل مصري صحيح من ١١ رقم");
    const data = await state(walkIn ? null : ticketToken(req));
    if (data.booking?.status === "active") return fail(res, "عندك دور بالفعل");
    if (!data.services.some(s => s.id === service_id)) return fail(res, "اختار خدمة متاحة");
    const barber = walkIn ? req.barber.user : user === "fastest" ? data.fastest : user;
    if (!data.barbers.some(b => b.user === barber && b.open))
      return fail(res, "الحلاق مش متاح للحجز دلوقتي");
    if (!walkIn && user === "fastest" && suggested && suggested !== barber)
      return fail(res, "أسرع حلاق اتغيّر، راجع الترشيح وأكّد تاني", 409);
    const token = secret();
    const { error } = await db.from("tickets").insert({
      user: barber, name: name.trim(), phone: number, token, service_id,
      status: walkIn ? "arrived" : "active",
    });
    if (error?.code === "23505") return fail(res, "الرقم ده عنده دور بالفعل", 409);
    if (error) throw error;
    changed();
    if (walkIn) return res.json(await dashboard(req.barber));
    res.cookie("ticket", token, { ...opts, maxAge: 7 * 86400000 }).json(await state(token));
  });
  pendingBooking = task.catch(() => {});
  return task;
}
app.post("/api/book", limit(25), route((req, res) => enqueue(req, res)));
app.post("/api/arrive", route(async (req, res) => {
  const token = ticketToken(req);
  const row = await result(db.from("tickets").update({ status: "arrived" })
    .eq("id", req.body?.id ?? 0).eq("token", token).eq("status", "active")
    .is("closed", null).is("started", null).select("id").maybeSingle());
  if (!row) return fail(res, "راجع حالة الحجز، الدور اتغيّر", 409);
  changed();
  res.json(await state(token));
}));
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
    changed();
    res.json(await state(ticketToken(req)));
  }),
);
app.post(
  "/api/login",
  limit(12),
  route(async (req, res) => {
    const { user: input, password } = req.body || {};
    const name = typeof input === "string" ? input.trim().replace(/\s+/g, " ").toLowerCase() : "";
    // Keep historical queue IDs stable while allowing staff to use their full names.
    const user = team.find(b => b.login.toLowerCase() === name || b.user === name)?.user;
    const a = user ? await getStaff(user, "salt,hash,enabled") : null;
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
    if (!cookie(req, "session")) return fail(res, "سجّل دخولك", 401);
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
const isAdmin = barber => barber?.user === "aseel";
const dashboard = async (b) => {
  const [account, rows, services] = await Promise.all([getStaff(b.user), queue(b.user), servicesQuery()]);
  return { ...b, isAdmin: isAdmin(b), open: account.open, enabled: account.enabled, break_until: account.break_until, rows, services };
};
app.post("/api/me/walk-in", route((req, res) => enqueue(req, res, true)));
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
      if ((await getStaff(user)).break_until > Date.now()) return fail(res, "أنهي الاستراحة الأول");
      const updated = await result(db.from("tickets").update({ started: Date.now() })
        .eq("id", id).is("closed", null).is("started", null).select("id").maybeSingle());
      if (!updated) return fail(res, "الدور اتغير، راجع القائمة", 409);
    } else if (
      (action === "done" && first.started) ||
      (action === "absent" && !first.started)
    ) {
      const updated = await result(db.from("tickets")
        .update({
          closed: Date.now(),
          status: action,
          name: null,
          phone: null,
        })
        .eq("id", id).is("closed", null)
        .eq("status", first.status)
        .filter("started", first.started ? "not.is" : "is", "null").select("id").maybeSingle());
      if (!updated) return fail(res, "الدور اتغير، راجع القائمة", 409);
    } else return fail(res, "اتأكد من حالة الدور");
    changed();
    res.json(await dashboard(req.barber));
  }),
);

const adminOnly = (req, res, next) =>
  isAdmin(req.barber) ? next() : fail(res, "صلاحية الإدارة مطلوبة", 403);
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
          .select("id,user,name,phone,started,service_id,status")
          .is("closed", null)
          .order("id"),
      ),
      result(
        db
          .from("tickets")
          .select("user,status,closed")
          .gte("closed", monthStart),
      ),
      result(db.from("staff").select("user,open,enabled,break_until")),
      servicesQuery(),
    ]);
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
      await result(db.from("sessions").delete().eq("user", user));
      return res.json({ ok: true, temporaryPassword: password });
    } else return fail(res, "إجراء غير معروف");
    changed();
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
    changed();
    res.json({ ok: true });
  }),
);
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error("Request failed:", err.message || err);
  fail(res, "تعذر تنفيذ الطلب", err.status || 500);
});
if (!onVercel && require.main === module)
  app.listen(process.env.PORT || 3000, () =>
    console.log("Salon ready. Supabase is the configured database."),
  );
module.exports = app;
