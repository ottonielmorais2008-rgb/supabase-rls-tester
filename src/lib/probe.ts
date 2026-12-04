import {
  expectedAccess,
  OPS,
  ROLES,
  TABLES,
  type CellResult,
  type Op,
  type Outcome,
  type Role,
  type TableName,
} from "./matrix.js";

export type EnvMap = Record<string, string | undefined>;

export interface ProbeConfig {
  url: string;
  anonKey: string;
  userA: { email: string; password: string };
  userB: { email: string; password: string };
}

export function readProbeConfig(env: EnvMap = process.env): ProbeConfig | undefined {
  const url = env.SUPABASE_URL?.trim();
  const anonKey = env.SUPABASE_ANON_KEY?.trim();
  const aEmail = env.DEMO_USER_A_EMAIL?.trim();
  const aPassword = env.DEMO_USER_A_PASSWORD?.trim();
  const bEmail = env.DEMO_USER_B_EMAIL?.trim();
  const bPassword = env.DEMO_USER_B_PASSWORD?.trim();
  if (!url || !anonKey || !aEmail || !aPassword || !bEmail || !bPassword) return undefined;
  return {
    url: url.replace(/\/+$/, ""),
    anonKey,
    userA: { email: aEmail, password: aPassword },
    userB: { email: bEmail, password: bPassword },
  };
}

export interface Session {
  accessToken: string;
  userId: string;
  expiresAt: number;
}

const sessionCache = new Map<string, Session>();

export function clearSessionCache(): void {
  sessionCache.clear();
}

export async function signIn(
  config: ProbeConfig,
  user: { email: string; password: string },
  fetchFn: typeof fetch = fetch,
  now = Date.now(),
): Promise<Session> {
  const cacheKey = `${config.url}|${user.email}`;
  const cached = sessionCache.get(cacheKey);
  if (cached && cached.expiresAt - 60_000 > now) return cached;

  const response = await fetchFn(`${config.url}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: config.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify({ email: user.email, password: user.password }),
  });
  if (!response.ok) throw new Error(`Demo user sign-in failed (HTTP ${response.status}).`);
  const body = (await response.json()) as { access_token?: string; expires_in?: number; user?: { id?: string } };
  if (!body.access_token || !body.user?.id) throw new Error("Demo user sign-in returned no session.");
  const session: Session = {
    accessToken: body.access_token,
    userId: body.user.id,
    expiresAt: now + (body.expires_in ?? 3600) * 1000,
  };
  sessionCache.set(cacheKey, session);
  return session;
}

interface Caller {
  role: Role;
  token: string;
}

export interface RestResult {
  status: number;
  rows: unknown[] | null;
  code?: string;
}

/** Minimal PostgREST client that never throws on HTTP errors. */
export class Rest {
  private readonly config: ProbeConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: ProbeConfig, fetchFn: typeof fetch = fetch) {
    this.config = config;
    this.fetchFn = fetchFn;
  }

  async request(
    caller: Caller,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    table: TableName,
    query: string,
    body?: unknown,
    prefer = "return=minimal",
  ): Promise<RestResult> {
    const response = await this.fetchFn(`${this.config.url}/rest/v1/${table}${query}`, {
      method,
      headers: {
        apikey: this.config.anonKey,
        Authorization: `Bearer ${caller.token}`,
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let parsed: unknown = null;
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
    }
    if (!response.ok) {
      const code = parsed && typeof parsed === "object" && "code" in parsed ? String((parsed as { code: unknown }).code) : undefined;
      return { status: response.status, rows: null, code };
    }
    return { status: response.status, rows: Array.isArray(parsed) ? parsed : null };
  }
}

export function describeHttp(result: RestResult): string {
  if (result.status >= 400) return `HTTP ${result.status}${result.code ? ` (${result.code})` : ""}`;
  if (result.rows) return `HTTP ${result.status}, ${result.rows.length} row${result.rows.length === 1 ? "" : "s"}`;
  return `HTTP ${result.status}`;
}

export interface ProbeDeps {
  fetchFn?: typeof fetch;
  newId?: () => string;
}

/**
 * Runs the 3 roles x 4 operations matrix against both demo tables.
 * Every test targets a note owned by user A. User A creates the fixtures,
 * verifies the effect of each attempt and removes everything afterwards,
 * so no service role key is needed.
 */
export async function runMatrix(config: ProbeConfig, deps: ProbeDeps = {}): Promise<CellResult[]> {
  const fetchFn = deps.fetchFn ?? fetch;
  const newId = deps.newId ?? (() => crypto.randomUUID());
  const rest = new Rest(config, fetchFn);

  const [a, b] = await Promise.all([signIn(config, config.userA, fetchFn), signIn(config, config.userB, fetchFn)]);
  const callers: Record<Role, Caller> = {
    anon: { role: "anon", token: config.anonKey },
    userA: { role: "userA", token: a.accessToken },
    userB: { role: "userB", token: b.accessToken },
  };
  const owner = callers.userA;
  const created = new Map<TableName, Set<string>>(TABLES.map((t) => [t, new Set<string>()]));

  async function createFixture(table: TableName): Promise<string> {
    const id = newId();
    const result = await rest.request(owner, "POST", table, "", { id, owner_id: a.userId, body: "fixture note" });
    if (result.status >= 400) throw new Error(`Could not create a fixture note as user A (${describeHttp(result)}).`);
    created.get(table)!.add(id);
    return id;
  }

  async function ownerRead(table: TableName, id: string): Promise<{ body?: string } | undefined> {
    const result = await rest.request(owner, "GET", table, `?id=eq.${id}&select=id,body`, undefined, "");
    if (result.status >= 400 || !result.rows) throw new Error(`User A could not verify the result (${describeHttp(result)}).`);
    return result.rows[0] as { body?: string } | undefined;
  }

  async function probe(table: TableName, role: Role, op: Op): Promise<CellResult> {
    const caller = callers[role];
    const base = { table, role, op, expected: expectedAccess(role, op) };
    try {
      let actual: Outcome;
      let evidence: string;
      if (op === "read") {
        const id = await createFixture(table);
        const result = await rest.request(caller, "GET", table, `?id=eq.${id}&select=id`, undefined, "");
        evidence = describeHttp(result);
        actual = result.rows && result.rows.length > 0 ? "allowed" : "denied";
      } else if (op === "insert") {
        const id = newId();
        created.get(table)!.add(id);
        const result = await rest.request(caller, "POST", table, "", { id, owner_id: a.userId, body: `inserted by ${role}` });
        evidence = describeHttp(result);
        actual = (await ownerRead(table, id)) ? "allowed" : "denied";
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
        actual = (await ownerRead(table, id)) ? "denied" : "allowed";
      }
      return { ...base, actual, evidence };
    } catch (error) {
      return { ...base, actual: "error", evidence: error instanceof Error ? error.message : "Unknown error" };
    }
  }

  try {
    const results: CellResult[] = [];
    for (const table of TABLES) {
      const cells = await Promise.all(ROLES.flatMap((role) => OPS.map((op) => probe(table, role, op))));
      results.push(...cells);
    }
    return results;
  } finally {
    await Promise.all(
      TABLES.map(async (table) => {
        const ids = [...created.get(table)!];
        if (ids.length === 0) return;
        await rest.request(owner, "DELETE", table, `?id=in.(${ids.join(",")})`).catch(() => undefined);
      }),
    );
  }
}
