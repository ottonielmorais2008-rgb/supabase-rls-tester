import { beforeEach, describe, expect, it } from "vitest";
import { executeRun } from "../src/lib/api";
import { cellStatus, summarize } from "../src/lib/matrix";
import { clearSessionCache, describeHttp, readProbeConfig, runMatrix, signIn, type ProbeConfig } from "../src/lib/probe";
import { mockResponse } from "./helpers";

const config: ProbeConfig = {
  url: "https://demo.supabase.co",
  anonKey: "anon-key",
  userA: { email: "a@example.com", password: "pa" },
  userB: { email: "b@example.com", password: "pb" },
};

const USERS: Record<string, { id: string; token: string; password: string }> = {
  "a@example.com": { id: "uid-a", token: "tok-a", password: "pa" },
  "b@example.com": { id: "uid-b", token: "tok-b", password: "pb" },
};

interface Row {
  id: string;
  owner_id: string;
  body: string;
}

/**
 * In-memory stand-in for Supabase Auth + PostgREST. broken_notes allows
 * everything; fixed_notes applies owner-only rules like the real policies.
 */
function fakeSupabase(options: { failSignIn?: boolean } = {}) {
  const tables: Record<string, Map<string, Row>> = { broken_notes: new Map(), fixed_notes: new Map() };
  let signIns = 0;

  const fetchFn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url.pathname === "/auth/v1/token") {
      signIns += 1;
      const body = JSON.parse(String(init?.body)) as { email: string; password: string };
      const user = USERS[body.email];
      if (options.failSignIn || !user || user.password !== body.password) return mockResponse(400, { error: "invalid" });
      return mockResponse(200, { access_token: user.token, expires_in: 3600, user: { id: user.id } });
    }
    const table = url.pathname.replace("/rest/v1/", "");
    const rows = tables[table]!;
    const token = (headers.Authorization ?? "").replace("Bearer ", "");
    const uid = Object.values(USERS).find((u) => u.token === token)?.id;
    const ownerOnly = table === "fixed_notes";
    const visible = (row: Row) => !ownerOnly || (uid !== undefined && row.owner_id === uid);
    const idFilter = url.searchParams.get("id") ?? "";
    const matches = (row: Row) =>
      idFilter.startsWith("eq.") ? row.id === idFilter.slice(3) : idFilter.startsWith("in.(") ? idFilter.slice(4, -1).split(",").includes(row.id) : true;

    switch (init?.method) {
      case "GET":
        return mockResponse(200, [...rows.values()].filter((r) => matches(r) && visible(r)).map(({ id, body }) => ({ id, body })));
      case "POST": {
        const row = JSON.parse(String(init.body)) as Row;
        if (ownerOnly && row.owner_id !== uid) return mockResponse(uid ? 403 : 401, { code: "42501" });
        rows.set(row.id, row);
        return mockResponse(201, undefined);
      }
      case "PATCH": {
        const patch = JSON.parse(String(init.body)) as Partial<Row>;
        for (const row of rows.values()) if (matches(row) && visible(row)) Object.assign(row, patch);
        return new Response(null, { status: 204 });
      }
      case "DELETE":
        for (const row of [...rows.values()]) if (matches(row) && visible(row)) rows.delete(row.id);
        return new Response(null, { status: 204 });
      default:
        return mockResponse(405, {});
    }
  };
  return { fetchFn: fetchFn as typeof fetch, tables, signIns: () => signIns };
}

let counter = 0;
const newId = () => `row-${++counter}`;

beforeEach(() => {
  clearSessionCache();
  counter = 0;
});

describe("runMatrix", () => {
  it("finds 8 leaks in the permissive table and none in the owner-only table", async () => {
    const fake = fakeSupabase();
    const cells = await runMatrix(config, { fetchFn: fake.fetchFn, newId });
    expect(cells).toHaveLength(24);

    const broken = summarize("broken_notes", cells);
    expect(broken).toMatchObject({ total: 12, passed: 4, failed: 8, leaks: 8, errors: 0 });

    const fixed = summarize("fixed_notes", cells);
    expect(fixed).toMatchObject({ total: 12, passed: 12, failed: 0, errors: 0 });
  });

  it("records HTTP evidence for each attempt", async () => {
    const fake = fakeSupabase();
    const cells = await runMatrix(config, { fetchFn: fake.fetchFn, newId });
    const anonInsert = cells.find((c) => c.table === "fixed_notes" && c.role === "anon" && c.op === "insert")!;
    expect(anonInsert.evidence).toBe("HTTP 401 (42501)");
    const bRead = cells.find((c) => c.table === "fixed_notes" && c.role === "userB" && c.op === "read")!;
    expect(bRead.evidence).toBe("HTTP 200, 0 rows");
    expect(cellStatus(bRead)).toBe("pass");
  });

  it("leaves no test rows behind", async () => {
    const fake = fakeSupabase();
    await runMatrix(config, { fetchFn: fake.fetchFn, newId });
    expect(fake.tables.broken_notes!.size).toBe(0);
    expect(fake.tables.fixed_notes!.size).toBe(0);
  });

  it("reuses demo sessions between runs", async () => {
    const fake = fakeSupabase();
    await runMatrix(config, { fetchFn: fake.fetchFn, newId });
    await runMatrix(config, { fetchFn: fake.fetchFn, newId });
    expect(fake.signIns()).toBe(2);
  });
});

describe("signIn", () => {
  it("throws a clear error when the demo account is rejected", async () => {
    const fake = fakeSupabase({ failSignIn: true });
    await expect(signIn(config, config.userA, fake.fetchFn)).rejects.toThrow("Demo user sign-in failed (HTTP 400).");
  });
});

describe("readProbeConfig", () => {
  it("needs every variable and trims the URL", () => {
    expect(readProbeConfig({ SUPABASE_URL: "x" })).toBeUndefined();
    const parsed = readProbeConfig({
      SUPABASE_URL: "https://demo.supabase.co/",
      SUPABASE_ANON_KEY: "k",
      DEMO_USER_A_EMAIL: "a",
      DEMO_USER_A_PASSWORD: "p",
      DEMO_USER_B_EMAIL: "b",
      DEMO_USER_B_PASSWORD: "q",
    });
    expect(parsed?.url).toBe("https://demo.supabase.co");
  });
});

describe("describeHttp", () => {
  it("formats errors and row counts", () => {
    expect(describeHttp({ status: 403, rows: null, code: "42501" })).toBe("HTTP 403 (42501)");
    expect(describeHttp({ status: 200, rows: [{}] })).toBe("HTTP 200, 1 row");
    expect(describeHttp({ status: 204, rows: null })).toBe("HTTP 204");
  });
});

describe("executeRun", () => {
  it("reports a missing configuration instead of crashing", async () => {
    const result = await executeRun({ env: {} });
    expect(result).toEqual({ ok: false, status: 503, error: "The demo Supabase project is not configured on this server." });
  });
});
