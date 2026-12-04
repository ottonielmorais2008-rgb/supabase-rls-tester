import { explainInputSchema, EXPLAIN_SYSTEM, buildUserPrompt, fallbackExplanation, finalizeModelOutput, type Explanation } from "./explain.js";
import { callGemini, getGeminiApiKey, getModelId } from "./gemini.js";
import { cors, methodOf, readJsonBody, tooLarge, type HttpRequest, type HttpResponse } from "./http.js";
import type { CellResult } from "./matrix.js";
import { readProbeConfig, runMatrix, type EnvMap } from "./probe.js";
import { allow, clientIp } from "./rate-limit.js";

export interface ApiDeps {
  env?: EnvMap;
  fetchFn?: typeof fetch;
  now?: number;
  sleep?: (ms: number) => Promise<void>;
}

export const EXPLAIN_ATTEMPTS = 3;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const RUN_LIMIT = 6;
export const EXPLAIN_LIMIT = 8;

function guard(req: HttpRequest, res: HttpResponse, key: string, limit: number, now?: number): boolean {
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
  if (!allow(`${key}:${ip}`, limit, 60_000, now)) {
    res.status(429).json({ error: "Too many requests. Wait a minute and try again." });
    return false;
  }
  return true;
}

export async function executeRun(deps: ApiDeps = {}): Promise<{ ok: true; cells: CellResult[] } | { ok: false; status: number; error: string }> {
  const config = readProbeConfig(deps.env ?? process.env);
  if (!config) return { ok: false, status: 503, error: "The demo Supabase project is not configured on this server." };
  try {
    const cells = await runMatrix(config, { fetchFn: deps.fetchFn });
    return { ok: true, cells };
  } catch (error) {
    return { ok: false, status: 502, error: error instanceof Error ? error.message : "The test run failed." };
  }
}

export async function executeExplain(
  body: unknown,
  deps: ApiDeps = {},
): Promise<{ ok: true; explanation: Explanation } | { ok: false; status: number; error: string }> {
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
      // The free tier sometimes answers 503 under load: retry, then fall back.
    }
  }
  return { ok: true, explanation: fallbackExplanation(input, "Gemini did not return a usable answer, so this is the built-in explanation.") };
}

export async function handleRunHttp(req: HttpRequest, res: HttpResponse, deps: ApiDeps = {}): Promise<void> {
  if (!guard(req, res, "run", RUN_LIMIT, deps.now)) return;
  const result = await executeRun(deps);
  if (!result.ok) {
    res.status(result.status).json({ error: result.error });
    return;
  }
  res.setHeader?.("Cache-Control", "no-store");
  res.status(200).json({ cells: result.cells, ranAt: new Date(deps.now ?? Date.now()).toISOString() });
}

export async function handleExplainHttp(req: HttpRequest, res: HttpResponse, deps: ApiDeps = {}): Promise<void> {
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
