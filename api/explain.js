// src/lib/explain.ts
import { z } from "zod";

// src/lib/matrix.ts
var ROLES = ["anon", "userA", "userB"];
var OPS = ["read", "insert", "update", "delete"];
var TABLES = ["broken_notes", "fixed_notes"];
var ROLE_LABELS = {
  anon: "Anonymous",
  userA: "User A (owner)",
  userB: "User B (other user)"
};

// src/lib/policies.ts
var TABLE_POLICY_SQL = {
  broken_notes: `alter table public.broken_notes enable row level security;

create policy "Anyone can do anything"
  on public.broken_notes
  for all
  to public
  using (true)
  with check (true);`,
  fixed_notes: `alter table public.fixed_notes enable row level security;

create policy "Owners can read their notes"
  on public.fixed_notes
  for select
  to authenticated
  using ((select auth.uid()) = owner_id);

create policy "Owners can insert their notes"
  on public.fixed_notes
  for insert
  to authenticated
  with check ((select auth.uid()) = owner_id);

create policy "Owners can update their notes"
  on public.fixed_notes
  for update
  to authenticated
  using ((select auth.uid()) = owner_id)
  with check ((select auth.uid()) = owner_id);

create policy "Owners can delete their notes"
  on public.fixed_notes
  for delete
  to authenticated
  using ((select auth.uid()) = owner_id);`
};
function ownerOnlyFixSql(table) {
  return `drop policy if exists "Anyone can do anything" on public.${table};

create policy "Owners can read their notes" on public.${table}
  for select to authenticated using ((select auth.uid()) = owner_id);
create policy "Owners can insert their notes" on public.${table}
  for insert to authenticated with check ((select auth.uid()) = owner_id);
create policy "Owners can update their notes" on public.${table}
  for update to authenticated
  using ((select auth.uid()) = owner_id) with check ((select auth.uid()) = owner_id);
create policy "Owners can delete their notes" on public.${table}
  for delete to authenticated using ((select auth.uid()) = owner_id);`;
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
var EXPLAIN_SYSTEM = `You are a Supabase security reviewer. You explain Row Level Security (RLS) test failures to a junior developer in plain English.
The app expects owner-only access: only the owner (user A) may read, insert, update or delete their notes; anonymous visitors and other signed-in users must be denied.
For each failure, explain in 1-3 short sentences why the current policy allowed or blocked it and what the risk is. Do not invent table names or columns beyond those given.
Then write one SQL block that fixes the table with owner-only policies using auth.uid() and the owner_id column. Use (select auth.uid()) and target the authenticated role.
Reply with JSON only: {"summary": string, "items": [{"role": "anon"|"userA"|"userB", "op": "read"|"insert"|"update"|"delete", "explanation": string}], "fixSql": string}.`;
function buildUserPrompt(input) {
  const lines = input.failures.map(
    (f) => `- role=${f.role} (${ROLE_LABELS[f.role]}), op=${f.op}, expected=${f.expected}, actual=${f.actual}, evidence=${f.evidence || "n/a"}`
  );
  return `Table: public.${input.table}
Columns: id uuid, owner_id uuid (references auth.users), body text, created_at timestamptz.

Current RLS setup:
${TABLE_POLICY_SQL[input.table]}

Failed checks:
${lines.join("\n")}`;
}
function extractJson(text) {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The model reply did not contain JSON.");
  return JSON.parse(candidate.slice(start, end + 1));
}
var FALLBACK_REASON = {
  read: "could read a note that belongs to user A",
  insert: "could create a note in user A's name",
  update: "could change user A's note",
  delete: "could delete user A's note"
};
function fallbackItem(table, f) {
  if (f.actual === "allowed") {
    const who = f.role === "anon" ? "An anonymous visitor" : "Another signed-in user";
    return {
      role: f.role,
      op: f.op,
      explanation: `${who} ${FALLBACK_REASON[f.op]}. The policy on ${table} does not compare owner_id with auth.uid(), so it lets this request through.`
    };
  }
  return {
    role: f.role,
    op: f.op,
    explanation: `The owner was blocked from this action. A policy for this operation is missing or too strict for ${table}.`
  };
}
function fallbackExplanation(input, notice) {
  return {
    table: input.table,
    source: "fallback",
    summary: `${input.failures.length} check(s) failed on ${input.table}. This is the built-in explanation, not an AI answer.`,
    items: input.failures.map((f) => fallbackItem(input.table, f)),
    fixSql: ownerOnlyFixSql(input.table),
    notice
  };
}
function finalizeModelOutput(input, raw) {
  const parsed = modelOutputSchema.safeParse(extractJson(raw));
  if (!parsed.success) throw new Error("The model reply did not match the expected shape.");
  const items = input.failures.map((f) => {
    const match = parsed.data.items.find((item) => item.role === f.role && item.op === f.op);
    return match ? { role: f.role, op: f.op, explanation: match.explanation.trim() } : fallbackItem(input.table, f);
  });
  return {
    table: input.table,
    source: "gemini",
    summary: parsed.data.summary.trim(),
    items,
    fixSql: parsed.data.fixSql.trim()
  };
}

// src/lib/gemini.ts
var DEFAULT_MODEL = "gemini-3.5-flash-lite";
function getGeminiApiKey(env = process.env) {
  const key = env.GEMINI_API_KEY ?? env.GOOGLE_GENERATIVE_AI_API_KEY ?? env.GOOGLE_API_KEY;
  if (!key || !key.trim()) return void 0;
  return key.trim();
}
function getModelId(env = process.env) {
  return env.GOOGLE_MODEL?.trim() || DEFAULT_MODEL;
}
async function callGemini(options) {
  const fetchFn = options.fetchFn ?? fetch;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(options.model)}:generateContent`;
  const response = await fetchFn(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: options.system }] },
      contents: [{ role: "user", parts: [{ text: options.user }] }],
      generationConfig: { temperature: 0.2, maxOutputTokens: 4096, responseMimeType: "application/json" }
    })
  });
  if (!response.ok) throw new Error(`The model service is unavailable right now (HTTP ${response.status}).`);
  const payload = await response.json();
  const text = payload.candidates?.[0]?.content?.parts?.map((part) => part.text ?? "").join("").trim();
  if (!text) throw new Error("The model returned an empty response.");
  return text;
}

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
function readJsonBody(req) {
  if (req.body == null || req.body === "") {
    return { ok: false, error: "Invalid JSON body." };
  }
  if (typeof req.body === "string") {
    try {
      return { ok: true, value: JSON.parse(req.body) };
    } catch {
      return { ok: false, error: "Invalid JSON body." };
    }
  }
  return { ok: true, value: req.body };
}
function cors(res) {
  res.setHeader?.("Access-Control-Allow-Origin", "*");
  res.setHeader?.("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader?.("Access-Control-Allow-Headers", "Content-Type");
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
var EXPLAIN_ATTEMPTS = 3;
var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
var EXPLAIN_LIMIT = 8;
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
async function executeExplain(body, deps = {}) {
  const parsed = explainInputSchema.safeParse(body);
  if (!parsed.success) return { ok: false, status: 400, error: "Send a table name and 1 to 12 failed checks." };
  const input = parsed.data;
  const env = deps.env ?? process.env;
  const apiKey = getGeminiApiKey(env);
  if (!apiKey) {
    return { ok: true, explanation: fallbackExplanation(input, "No Gemini key is configured, so this is the built-in explanation.") };
  }
  const system = EXPLAIN_SYSTEM;
  const user = buildUserPrompt(input);
  const model = getModelId(env);
  const sleep = deps.sleep ?? defaultSleep;
  for (let attempt = 0; attempt < EXPLAIN_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(1500 * attempt);
    try {
      const raw = await callGemini({ system, user, model, apiKey, fetchFn: deps.fetchFn });
      return { ok: true, explanation: finalizeModelOutput(input, raw) };
    } catch {
    }
  }
  return { ok: true, explanation: fallbackExplanation(input, "Gemini did not return a usable answer, so this is the built-in explanation.") };
}
async function handleExplainHttp(req, res, deps = {}) {
  if (!guard(req, res, "explain", EXPLAIN_LIMIT, deps.now)) return;
  const body = readJsonBody(req);
  if (!body.ok) {
    res.status(400).json({ error: body.error });
    return;
  }
  const result = await executeExplain(body.value, deps);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.setHeader?.("Cache-Control", "no-store");
  res.status(200).json(result.explanation);
}

// server/explain.ts
var maxDuration = 30;
async function handler(req, res) {
  await handleExplainHttp(req, res);
}
export {
  handler as default,
  maxDuration
};
