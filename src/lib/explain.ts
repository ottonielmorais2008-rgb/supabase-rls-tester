import { z } from "zod";
import { OPS, ROLE_LABELS, ROLES, TABLES, type Op, type Role, type TableName } from "./matrix.js";
import { ownerOnlyFixSql, TABLE_POLICY_SQL } from "./policies.js";

export const failureSchema = z.object({
  role: z.enum(ROLES),
  op: z.enum(OPS),
  expected: z.enum(["allowed", "denied"]),
  actual: z.enum(["allowed", "denied"]),
  evidence: z.string().max(200).default(""),
});

export const explainInputSchema = z.object({
  table: z.enum(TABLES),
  failures: z.array(failureSchema).min(1).max(12),
});

export type ExplainInput = z.infer<typeof explainInputSchema>;
export type Failure = z.infer<typeof failureSchema>;

export const modelOutputSchema = z.object({
  summary: z.string().min(1).max(1200),
  items: z
    .array(
      z.object({
        role: z.enum(ROLES),
        op: z.enum(OPS),
        explanation: z.string().min(1).max(800),
      }),
    )
    .max(24),
  fixSql: z.string().min(1).max(4000),
});

export type ModelOutput = z.infer<typeof modelOutputSchema>;

export interface ExplainedFailure {
  role: Role;
  op: Op;
  explanation: string;
}

export interface Explanation {
  table: TableName;
  source: "gemini" | "fallback";
  summary: string;
  items: ExplainedFailure[];
  fixSql: string;
  notice?: string;
}

export const EXPLAIN_SYSTEM = `You are a Supabase security reviewer. You explain Row Level Security (RLS) test failures to a junior developer in plain English.
The app expects owner-only access: only the owner (user A) may read, insert, update or delete their notes; anonymous visitors and other signed-in users must be denied.
For each failure, explain in 1-3 short sentences why the current policy allowed or blocked it and what the risk is. Do not invent table names or columns beyond those given.
Then write one SQL block that fixes the table with owner-only policies using auth.uid() and the owner_id column. Use (select auth.uid()) and target the authenticated role.
Reply with JSON only: {"summary": string, "items": [{"role": "anon"|"userA"|"userB", "op": "read"|"insert"|"update"|"delete", "explanation": string}], "fixSql": string}.`;

export function buildUserPrompt(input: ExplainInput): string {
  const lines = input.failures.map(
    (f) => `- role=${f.role} (${ROLE_LABELS[f.role]}), op=${f.op}, expected=${f.expected}, actual=${f.actual}, evidence=${f.evidence || "n/a"}`,
  );
  return `Table: public.${input.table}
Columns: id uuid, owner_id uuid (references auth.users), body text, created_at timestamptz.

Current RLS setup:
${TABLE_POLICY_SQL[input.table]}

Failed checks:
${lines.join("\n")}`;
}

/** Pulls the first JSON object out of a model reply, tolerating code fences. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The model reply did not contain JSON.");
  return JSON.parse(candidate.slice(start, end + 1));
}

const FALLBACK_REASON: Record<Op, string> = {
  read: "could read a note that belongs to user A",
  insert: "could create a note in user A's name",
  update: "could change user A's note",
  delete: "could delete user A's note",
};

function fallbackItem(table: TableName, f: Failure): ExplainedFailure {
  if (f.actual === "allowed") {
    const who = f.role === "anon" ? "An anonymous visitor" : "Another signed-in user";
    return {
      role: f.role,
      op: f.op,
      explanation: `${who} ${FALLBACK_REASON[f.op]}. The policy on ${table} does not compare owner_id with auth.uid(), so it lets this request through.`,
    };
  }
  return {
    role: f.role,
    op: f.op,
    explanation: `The owner was blocked from this action. A policy for this operation is missing or too strict for ${table}.`,
  };
}

export function fallbackExplanation(input: ExplainInput, notice: string): Explanation {
  return {
    table: input.table,
    source: "fallback",
    summary: `${input.failures.length} check(s) failed on ${input.table}. This is the built-in explanation, not an AI answer.`,
    items: input.failures.map((f) => fallbackItem(input.table, f)),
    fixSql: ownerOnlyFixSql(input.table),
    notice,
  };
}

/**
 * Validates a model reply and keeps only explanations for failures that were
 * actually sent. Failures the model skipped get the built-in explanation.
 */
export function finalizeModelOutput(input: ExplainInput, raw: string): Explanation {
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
    fixSql: parsed.data.fixSql.trim(),
  };
}
