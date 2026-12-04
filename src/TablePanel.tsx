import { useState } from "react";
import { explainFailures } from "./lib/client";
import type { Explanation } from "./lib/explain";
import { failuresOf, OP_LABELS, ROLE_LABELS, summarize, TABLE_LABELS, type CellResult, type TableName } from "./lib/matrix";
import { TABLE_POLICY_SQL } from "./lib/policies";
import { Matrix } from "./Matrix";

type ExplainState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; explanation: Explanation };

export function TablePanel({ table, cells }: { table: TableName; cells: CellResult[] }) {
  const [state, setState] = useState<ExplainState>({ kind: "idle" });
  const summary = summarize(table, cells);
  const failures = failuresOf(table, cells);

  async function explain() {
    setState({ kind: "loading" });
    try {
      setState({ kind: "ready", explanation: await explainFailures(table, failures) });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : "Something went wrong." });
    }
  }

  return (
    <section className="panel" aria-labelledby={`${table}-title`}>
      <header className="panel-head">
        <div>
          <h2 id={`${table}-title`}>{TABLE_LABELS[table]}</h2>
          <p className="muted small">
            {summary.passed}/{summary.total} passed
            {summary.leaks > 0 ? ` · ${summary.leaks} data leak${summary.leaks === 1 ? "" : "s"}` : ""}
            {summary.errors > 0 ? ` · ${summary.errors} error${summary.errors === 1 ? "" : "s"}` : ""}
          </p>
        </div>
        <span className={`badge ${summary.failed + summary.errors === 0 ? "ok" : "bad"}`}>
          {summary.failed + summary.errors === 0 ? "Owner-only" : "Leaky"}
        </span>
      </header>

      <Matrix table={table} cells={cells} />

      <details className="sql">
        <summary>Current RLS setup</summary>
        <pre>
          <code>{TABLE_POLICY_SQL[table]}</code>
        </pre>
      </details>

      {failures.length > 0 && (
        <div className="explain">
          {state.kind !== "ready" && (
            <button type="button" onClick={explain} disabled={state.kind === "loading"}>
              {state.kind === "loading" ? "Asking Gemini..." : `Explain ${failures.length} failure${failures.length === 1 ? "" : "s"} with AI`}
            </button>
          )}
          {state.kind === "error" && <p className="error-text">{state.message}</p>}
          {state.kind === "ready" && <ExplanationView explanation={state.explanation} />}
        </div>
      )}
    </section>
  );
}

function ExplanationView({ explanation }: { explanation: Explanation }) {
  return (
    <div className="explanation">
      <p className="source">
        {explanation.source === "gemini" ? "Explained by Gemini" : "Built-in explanation"}
        {explanation.notice ? ` · ${explanation.notice}` : ""}
      </p>
      <p>{explanation.summary}</p>
      <ul>
        {explanation.items.map((item) => (
          <li key={`${item.role}-${item.op}`}>
            <b>
              {ROLE_LABELS[item.role]} · {OP_LABELS[item.op]}:
            </b>{" "}
            {item.explanation}
          </li>
        ))}
      </ul>
      <h3>Suggested fix</h3>
      <pre>
        <code>{explanation.fixSql}</code>
      </pre>
      <p className="muted small">Review AI-generated SQL before running it. This demo never runs it for you.</p>
    </div>
  );
}
