// src/lib/explain.ts
import { z } from "zod";

// src/lib/matrix.ts
var ROLES = ["anon", "userA", "userB"];
var OPS = ["read", "insert", "update", "delete"];
var TABLES = ["broken_notes", "fixed_notes"];
function expectedAccess(role, _op) {
  return role === "userA" ? "allowed" : "denied";
}

// src/lib/explain.ts
var failureSchema = z.object({
  role: z.enum(ROLES),
  op: z.enum(OPS),
  expected: z.enum(["allowed", "denied"]),
  actual: z.enum(["allowed", "denied"]),
  evidence: z.string().max(200).default("")
});
var explainInputSchema = z.object({
  table: z.enum(TABLES),
  failures: z.array(failureSchema).min(1).max(12)
});
var modelOutputSchema = z.object({
  summary: z.string().min(1).max(1200),
  items: z.array(
    z.object({
      role: z.enum(ROLES),
      op: z.enum(OPS),
      explanation: z.string().min(1).max(800)
    })
  ).max(24),
  fixSql: z.string().min(1).max(4e3)
});

// src/lib/http.ts
var MAX_BODY_BYTES = 6e4;
function methodOf(req) {
  return (req.method ?? "GET").toUpperCase();
}
function header(req, name) {
  const value = req.headers?.[name] ?? req.headers?.[name.toLowerCase()];
  if (Array.isArray(value)) return value[0];
  return value;
}
function byteLength(value) {
  return new TextEncoder().encode(value).length;
}
function tooLarge(req, max = MAX_BODY_BYTES) {
  const length = header(req, "content-length");
  if (length && Number(length) > max) return true;
  if (typeof req.body === "string" && byteLength(req.body) > max) return true;
  return false;
}
function cors(res) {
  res.setHeader?.("Access-Control-Allow-Origin", "*");
  res.setHeader?.("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader?.("Access-Control-Allow-Headers", "Content-Type");
}

// src/lib/probe.ts
function readProbeConfig(env = process.env) {
  const url = env.SUPABASE_URL?.trim();
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  const aEmail = env.DEMO_USER_A_EMAIL?.trim();
  const aPassword = env.DEMO_USER_A_PASSWORD?.trim();
  const bEmail = env.DEMO_USER_B_EMAIL?.trim();
  const bPassword = env.DEMO_USER_B_PASSWORD?.trim();
  if (!url || !anonKey || !aEmail || !aPassword || !bEmail || !bPassword) return void 0;
  return {
    url: url.replace(/\/+$/, ""),
    anonKey,
    userA: { email: aEmail, password: aPassword },
    userB: { email: bEmail, password: bPassword }
  };
}
var sessionCache = /* @__PURE__ */ new Map();
async function signIn(config, user, fetchFn = fetch, now = Date.now()) {
  const cacheKey = `${config.url}|${user.email}`;
  const cached = sessionCache.get(cacheKey);
  if (cached && cached.expiresAt - 6e4 > now) return cached;
  const response = await fetchFn(`${config.url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: config.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password: user.password })
  });
  if (!response.ok) throw new Error(`Demo user sign-in failed (HTTP ${response.status}).`);
  const body = await response.json();
  if (!body.access_token || !body.user?.id) throw new Error("Demo user sign-in returned no session.");
  const session = {
    accessToken: body.access_token,
    userId: body.user.id,
    expiresAt: now + (body.expires_in ?? 3600) * 1e3
  };
  sessionCache.set(cacheKey, session);
  return session;
}
var Rest = class {
  config;
  fetchFn;
  constructor(config, fetchFn = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }
  async request(caller, method, table, query, body, prefer = "return=minimal") {
    const response = await this.fetchFn(`${this.config.url}/rest/v1/${table}${query}`, {
      method,
      headers: {
        apikey: this.config.anonKey,
        Authorization: `Bearer ${caller.token}`,
        "Content-Type": "application/json",
        ...prefer ? { Prefer: prefer } : {}
      },
      body: body === void 0 ? void 0 : JSON.stringify(body)
    });
    const text = await response.text();
    let parsed = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const code = parsed && typeof parsed === "object" && "code" in parsed ? String(parsed.code) : void 0;
      return { status: response.status, rows: null, code };
    }
    return { status: response.status, rows: Array.isArray(parsed) ? parsed : null };
  }
};
function describeHttp(result) {
  if (result.status >= 400) return `HTTP ${result.status}${result.code ? ` (${result.code})` : ""}`;
  if (result.rows) return `HTTP ${result.status}, ${result.rows.length} row${result.rows.length === 1 ? "" : "s"}`;
  return `HTTP ${result.status}`;
}
async function runMatrix(config, deps = {}) {
  const fetchFn = deps.fetchFn ?? fetch;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const rest = new Rest(config, fetchFn);
  const [a, b] = await Promise.all([signIn(config, config.userA, fetchFn), signIn(config, config.userB, fetchFn)]);
  const callers = {
    anon: { role: "anon", token: config.anonKey },
    userA: { role: "userA", token: a.accessToken },
    userB: { role: "userB", token: b.accessToken }
  };
  const owner = callers.userA;
  const created = new Map(TABLES.map((t) => [t, /* @__PURE__ */ new Set()]));
  async function createFixture(table) {
    const id = newId();
    const result = await rest.request(owner, "POST", table, "", { id, owner_id: a.userId, body: "fixture note" });
    if (result.status >= 400) throw new Error(`Could not create a fixture note as user A (${describeHttp(result)}).`);
    created.get(table).add(id);
    return id;
  }
  async function ownerRead(table, id) {
    const result = await rest.request(owner, "GET", table, `?id=eq.${id}&select=id,body`, void 0, "");
    if (result.status >= 400 || !result.rows) throw new Error(`User A could not verify the result (${describeHttp(result)}).`);
    return result.rows[0];
  }
  async function probe(table, role, op) {
    const caller = callers[role];
    const base = { table, role, op, expected: expectedAccess(role, op) };
    try {
      let actual;
      let evidence;
      if (op === "read") {
        const id = await createFixture(table);
        const result = await rest.request(caller, "GET", table, `?id=eq.${id}&select=id`, void 0, "");
        evidence = describeHttp(result);
        actual = result.rows && result.rows.length > 0 ? "allowed" : "denied";
      } else if (op === "insert") {
        const id = newId();
        created.get(table).add(id);
        const result = await rest.request(caller, "POST", table, "", { id, owner_id: a.userId, body: `inserted by ${role}` });
        evidence = describeHttp(result);
        actual = await ownerRead(table, id) ? "allowed" : "denied";
      } else if (op === "update") {
        const id = await createFixture(table);
        const marker = `updated by ${role}`;
        const result = await rest.request(caller, "PATCH", table, `?id=eq.${id}`, { body: marker });
        evidence = describeHttp(result);
        actual = (await ownerRead(table, id))?.body === marker ? "allowed" : "denied";
      } else {
        const id = await createFixture(table);
        const result = await rest.request(caller, "DELETE", table, `?id=eq.${id}`);
        evidence = describeHttp(result);
        actual = await ownerRead(table, id) ? "denied" : "allowed";
      }
      return { ...base, actual, evidence };
    } catch (error) {
      return { ...base, actual: "error", evidence: error instanceof Error ? error.message : "Unknown error" };
    }
  }
  try {
    const results = [];
    for (const table of TABLES) {
      const cells = await Promise.all(ROLES.flatMap((role) => OPS.map((op) => probe(table, role, op))));
      results.push(...cells);
    }
    return results;
  } finally {
    await Promise.all(
      TABLES.map(async (table) => {
        const ids = [...created.get(table)];
        if (ids.length === 0) return;
        await rest.request(owner, "DELETE", table, `?id=in.(${ids.join(",")})`).catch(() => void 0);
      })
    );
  }
}

// src/lib/rate-limit.ts
var hits = /* @__PURE__ */ new Map();
function allow(key, limit = 20, windowMs = 6e4, now = Date.now()) {
  const recent = (hits.get(key) ?? []).filter((time) => now - time < windowMs);
  if (recent.length >= limit) {
    hits.set(key, recent);
    return false;
  }
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 5e3) hits.clear();
  return true;
}
function clientIp(headers, fallback = "unknown") {
  const forwarded = headers["x-forwarded-for"];
  const value = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (value && value.trim()) return value.split(",")[0].trim();
  const real = headers["x-real-ip"];
  const realValue = Array.isArray(real) ? real[0] : real;
  if (realValue && realValue.trim()) return realValue.trim();
  return fallback;
}

// src/lib/api.ts
var RUN_LIMIT = 6;
function guard(req, res, key, limit, now) {
  cors(res);
  const method = methodOf(req);
  if (method === "OPTIONS") {
    res.status(204).json(null);
    return false;
  }
  if (method !== "POST") {
    res.setHeader?.("Allow", "POST, OPTIONS");
    res.status(405).json({ error: "Use POST." });
    return false;
  }
  if (tooLarge(req)) {
    res.status(413).json({ error: "Request body is too large." });
    return false;
  }
  const ip = clientIp(req.headers ?? {}, req.socket?.remoteAddress);
  if (!allow(`${key}:${ip}`, limit, 6e4, now)) {
    res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
    return false;
  }
  return true;
}
async function executeRun(deps = {}) {
  const config = readProbeConfig(deps.env ?? process.env);
  if (!config) return { ok: false, status: 503, error: "The demo Supabase project is not configured on this server." };
  try {
    const cells = await runMatrix(config, { fetchFn: deps.fetchFn });
    return { ok: true, cells };
  } catch (error) {
    return { ok: false, status: 502, error: error instanceof Error ? error.message : "The test run failed." };
  }
}
async function handleRunHttp(req, res, deps = {}) {
  if (!guard(req, res, "run", RUN_LIMIT, deps.now)) return;
  const result = await executeRun(deps);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.setHeader?.("Cache-Control", "no-store");
  res.status(200).json({ cells: result.cells, ranAt: new Date(deps.now ?? Date.now()).toISOString() });
}

// server/run.ts
var maxDuration = 30;
async function handler(req, res) {
  await handleRunHttp(req, res);
}
export {
  handler as default,
  maxDuration
};
