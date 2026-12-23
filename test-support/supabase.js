// Local PostgREST double for the subset used by the salon. No shared database or credentials.
const express = require("express");
const { once } = require("node:events");

async function testDatabase(t) {
  const tables = {
    staff: [],
    tickets: [],
    sessions: [],
    services: [
      { id: "haircut", name: "قص الشعر", minutes: 30, price_egp: 80, active: true, sort_order: 1 },
      { id: "beard", name: "تهذيب الدقن", minutes: 10, price_egp: null, active: true, sort_order: 2 },
    ],
  };
  const api = express();
  const files = new Map();
  api.post(
    "/storage/v1/object/salon-profiles/:dir/:file",
    express.raw({ type: () => true, limit: "512kb" }),
    (req, res) => {
      const key = req.params.dir + "/" + req.params.file;
      if (files.has(key))
        return res.status(409).json({ error: "Duplicate", statusCode: "409", message: "exists" });
      files.set(key, req.body);
      res.json({ Key: key });
    },
  );
  api.get("/storage/v1/object/:bucket/:dir/:file", (req, res) => {
    const body = files.get(req.params.dir + "/" + req.params.file);
    if (!body) return res.sendStatus(404);
    res.send(body);
  });
  api.get("/storage/v1/object/authenticated/:bucket/:dir/:file", (req, res) => {
    res.send(files.get(req.params.dir + "/" + req.params.file));
  });
  const calls = [];
  api.use(express.json());
  api.post("/storage/v1/object/list/salon-profiles", (_, res) => {
    res.json(
      [...files.keys()]
        .filter((k) => k.startsWith("team/"))
        .sort()
        .reverse()
        .map((k) => ({ name: k.slice(5) })),
    );
  });
  api.delete("/storage/v1/object/salon-profiles", (req, res) => {
    req.body.prefixes.forEach((k) => files.delete(k));
    res.json([]);
  });
  api.all("/rest/v1/:table", (req, res) => {
    const table = req.params.table;
    calls.push([req.method, table, req.query.select]);
    const rows = tables[table];
    if (req.method === "POST") {
      const row = req.body;
      if (table === "tickets") {
        if (row.phone && rows.some((r) => !r.closed && r.phone === row.phone))
          return res.status(409).json({ code: "23505" });
        Object.assign(row, { id: rows.length + 1, closed: null, started: null });
      }
      if (table === "staff") Object.assign(row, { enabled: true, break_until: null });
      rows.push(row);
      return res.status(201).end();
    }
    const { select, order, limit, ...filters } = req.query;
    let matches = rows.filter((row) =>
      Object.entries(filters).every(([key, value]) => {
        const field = row[key];
        if (value === "is.null") return field == null;
        if (value === "not.is.null") return field != null;
        const [op, target] = value.split(".");
        if (op === "eq") return String(field) === target;
        if (op === "gt") return field > Number(target);
        if (op === "gte") return field >= Number(target);
        if (op === "lte") return field <= Number(target);
        throw Error(value);
      }),
    );
    if (order) {
      const [key, dir] = order.split(".");
      matches.sort((a, b) => (a[key] - b[key]) * (dir === "desc" ? -1 : 1));
    }
    if (limit) matches = matches.slice(0, Number(limit));
    if (req.method === "PATCH") matches.forEach((row) => Object.assign(row, req.body));
    if (req.method === "DELETE") tables[table] = rows.filter((r) => !matches.includes(r));
    if (req.method !== "GET" && !select) return res.status(204).end();
    const out = matches.map((row) => Object.fromEntries(select.split(",").map((k) => [k, row[k]])));
    res.json(req.get("accept")?.includes("vnd.pgrst.object") ? (out[0] ?? null) : out);
  });
  const server = api.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  process.env.SUPABASE_URL = "http://127.0.0.1:" + server.address().port;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "local-test-only";
  return { tables, calls };
}
module.exports = testDatabase;
