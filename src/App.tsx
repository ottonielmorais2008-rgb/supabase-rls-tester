import { useState } from "react";
import { runTests, type RunResponse } from "./lib/client";
import { TABLES } from "./lib/matrix";
import { TablePanel } from "./TablePanel";

type RunState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; run: RunResponse };

export function App() {
  const [state, setState] = useState<RunState>({ kind: "idle" });

  async function run() {
    setState({ kind: "loading" });
    try {
      setState({ kind: "ready", run: await runTests() });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : "Something went wrong." });
    }
  }

  return (
    <main className="page">
      <header className="hero">
        <div>
          <p className="eyebrow">Supabase · Row Level Security</p>
          <h1>Supabase RLS Tester</h1>
          <p className="lede">
            Turning RLS on is not the same as being protected. This app signs in as an anonymous visitor, as the owner of
            a note (user A) and as another user (user B), then tries to read, insert, update and delete user A&apos;s note
            on two demo tables: one with a policy that allows everything, and one with owner-only policies.
          </p>
        </div>
        <button type="button" className="primary" onClick={run} disabled={state.kind === "loading"}>
          {state.kind === "loading" ? "Running 24 checks..." : state.kind === "ready" ? "Run again" : "Run the tests"}
        </button>
      </header>

      <section className="legend">
        <p>
          <b>Expected:</b> only user A may touch user A&apos;s note. Anonymous and user B must be denied.{" "}
          <span className="pill pass">PASS</span> matches the expectation, <span className="pill fail">FAIL</span> does not.
        </p>
        <p className="muted small">
          Runs only against this app&apos;s own demo Supabase project with two throwaway test accounts. Credentials stay on
          the server. Every test note is removed after the run.
        </p>
      </section>

      {state.kind === "idle" && <p className="muted">Press &quot;Run the tests&quot; to probe the live demo database.</p>}
      {state.kind === "loading" && <p className="muted">Signing in and probing both tables...</p>}
      {state.kind === "error" && (
        <div className="notice error" role="alert">
          <p>{state.message}</p>
          <button type="button" onClick={run}>
            Try again
          </button>
        </div>
      )}
      {state.kind === "ready" && (
        <>
          <p className="muted small">Last run: {new Date(state.run.ranAt).toLocaleString()}</p>
          <div className="panels">
            {TABLES.map((table) => (
              <TablePanel key={`${table}-${state.run.ranAt}`} table={table} cells={state.run.cells} />
            ))}
          </div>
        </>
      )}

      <footer className="foot muted small">
        Built with React, TypeScript, Supabase and Gemini.{" "}
        <a href="https://github.com/ottonielmorais2008-rgb/supabase-rls-tester">Source on GitHub</a>
      </footer>
    </main>
  );
}
