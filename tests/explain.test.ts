import { beforeEach, describe, expect, it, vi } from "vitest";
import { executeExplain, EXPLAIN_ATTEMPTS, handleExplainHttp } from "../src/lib/api";
import { buildUserPrompt, extractJson, fallbackExplanation, finalizeModelOutput, type ExplainInput } from "../src/lib/explain";
import { resetRateLimit } from "../src/lib/rate-limit";
import { mockResponse } from "./helpers";

const input: ExplainInput = {
  table: "broken_notes",
  failures: [
    { role: "anon", op: "read", expected: "denied", actual: "allowed", evidence: "HTTP 200, 1 row" },
    { role: "userB", op: "delete", expected: "denied", actual: "allowed", evidence: "HTTP 204" },
  ],
};

const goodReply = JSON.stringify({
  summary: "The policy allows everyone.",
  items: [
    { role: "anon", op: "read", explanation: "using (true) lets anonymous visitors read." },
    { role: "userB", op: "delete", explanation: "Any user can delete any row." },
  ],
  fixSql: "create policy ...;",
});

function geminiReply(text: string) {
  return mockResponse(200, { candidates: [{ content: { parts: [{ text }] } }] });
}

const env = { GEMINI_API_KEY: "test-key" };
const noSleep = async () => undefined;

beforeEach(() => resetRateLimit());

describe("buildUserPrompt", () => {
  it("includes the table policy and every failure", () => {
    const prompt = buildUserPrompt(input);
    expect(prompt).toContain('create policy "Anyone can do anything"');
    expect(prompt).toContain("role=anon (Anonymous), op=read, expected=denied, actual=allowed");
    expect(prompt).toContain("role=userB");
  });
});

describe("extractJson", () => {
  it("reads plain and fenced JSON", () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
    expect(extractJson('Here:\n```json\n{"a":2}\n```')).toEqual({ a: 2 });
  });

  it("throws when there is no JSON object", () => {
    expect(() => extractJson("no json here")).toThrow();
  });
});

describe("finalizeModelOutput", () => {
  it("maps model items onto the failures that were sent", () => {
    const result = finalizeModelOutput(input, goodReply);
    expect(result.source).toBe("gemini");
    expect(result.items).toHaveLength(2);
    expect(result.items[1]).toEqual({ role: "userB", op: "delete", explanation: "Any user can delete any row." });
  });

  it("drops extra items and fills missing ones with the built-in text", () => {
    const reply = JSON.stringify({
      summary: "s",
      items: [{ role: "userA", op: "update", explanation: "not asked" }],
      fixSql: "x",
    });
    const result = finalizeModelOutput(input, reply);
    expect(result.items.map((i) => `${i.role}:${i.op}`)).toEqual(["anon:read", "userB:delete"]);
    expect(result.items[0]!.explanation).toContain("anonymous visitor");
  });

  it("rejects a reply with the wrong shape", () => {
    expect(() => finalizeModelOutput(input, JSON.stringify({ summary: "s" }))).toThrow();
  });
});

describe("fallbackExplanation", () => {
  it("is labelled as not coming from the AI and suggests owner-only SQL", () => {
    const result = fallbackExplanation(input, "no key");
    expect(result.source).toBe("fallback");
    expect(result.summary).toContain("not an AI answer");
    expect(result.fixSql).toContain("auth.uid()");
  });
});

describe("executeExplain", () => {
  it("rejects invalid input", async () => {
    const result = await executeExplain({ table: "users", failures: [] }, { env });
    expect(result.ok).toBe(false);
  });

  it("uses the fallback without calling Gemini when no key is set", async () => {
    const fetchFn = vi.fn();
    const result = await executeExplain(input, { env: {}, fetchFn });
    expect(fetchFn).not.toHaveBeenCalled();
    expect(result.ok && result.explanation.source).toBe("fallback");
  });

  it("returns the Gemini explanation and sends the key in a header, not the URL", async () => {
    const fetchFn = vi.fn().mockResolvedValue(geminiReply(goodReply));
    const result = await executeExplain(input, { env, fetchFn, sleep: noSleep });
    expect(result.ok && result.explanation.source).toBe("gemini");
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(String(url)).not.toContain("test-key");
    expect((init as RequestInit).headers).toMatchObject({ "x-goog-api-key": "test-key" });
  });

  it("retries after a 503 and succeeds", async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(mockResponse(503, { error: "overloaded" }))
      .mockResolvedValueOnce(geminiReply(goodReply));
    const result = await executeExplain(input, { env, fetchFn, sleep: noSleep });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(result.ok && result.explanation.source).toBe("gemini");
  });

  it("falls back after repeated bad replies", async () => {
    const fetchFn = vi.fn().mockResolvedValue(geminiReply("not json"));
    const result = await executeExplain(input, { env, fetchFn, sleep: noSleep });
    expect(fetchFn).toHaveBeenCalledTimes(EXPLAIN_ATTEMPTS);
    expect(result.ok && result.explanation.source).toBe("fallback");
    expect(result.ok && result.explanation.notice).toContain("Gemini did not return");
  });
});

describe("handleExplainHttp", () => {
  function res() {
    const out: { status?: number; body?: unknown } = {};
    const response = {
      status(code: number) {
        out.status = code;
        return response;
      },
      json(body: unknown) {
        out.body = body;
      },
      setHeader() {},
    };
    return { out, response };
  }

  it("only accepts POST", async () => {
    const { out, response } = res();
    await handleExplainHttp({ method: "GET" }, response, { env });
    expect(out.status).toBe(405);
  });

  it("rejects malformed JSON", async () => {
    const { out, response } = res();
    await handleExplainHttp({ method: "POST", body: "{bad" }, response, { env });
    expect(out.status).toBe(400);
  });

  it("rate limits repeated calls from one address", async () => {
    let last = 0;
    for (let i = 0; i < 9; i += 1) {
      const { out, response } = res();
      await handleExplainHttp({ method: "POST", body: JSON.stringify(input), headers: { "x-forwarded-for": "1.2.3.4" } }, response, { env: {} });
      last = out.status ?? 0;
    }
    expect(last).toBe(429);
  });
});
