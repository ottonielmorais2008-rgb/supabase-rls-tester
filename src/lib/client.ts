import type { Explanation } from "./explain.js";
import type { CellResult, TableName } from "./matrix.js";

export interface RunResponse {
  cells: CellResult[];
  ranAt: string;
}

async function postJson<T>(url: string, body: unknown, fetchFn: typeof fetch = fetch): Promise<T> {
  let response: Response;
  try {
    response = await fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Network error. Check your connection and try again.");
  }
  const payload = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.error ?? `Request failed (HTTP ${response.status}).`);
  return payload;
}

export function runTests(fetchFn?: typeof fetch): Promise<RunResponse> {
  return postJson<RunResponse>("/api/run", {}, fetchFn);
}

export function explainFailures(table: TableName, failures: CellResult[], fetchFn?: typeof fetch): Promise<Explanation> {
  return postJson<Explanation>(
    "/api/explain",
    {
      table,
      failures: failures.map(({ role, op, expected, actual, evidence }) => ({ role, op, expected, actual, evidence })),
    },
    fetchFn,
  );
}
