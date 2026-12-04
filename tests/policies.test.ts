import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ownerOnlyFixSql, TABLE_POLICY_SQL } from "../src/lib/policies";

const migration = readFileSync(new URL("../supabase/migrations/20261204170000_rls_demo_tables.sql", import.meta.url), "utf8");

describe("TABLE_POLICY_SQL", () => {
  it("matches the migration file for both tables", () => {
    expect(migration).toContain(TABLE_POLICY_SQL.broken_notes);
    expect(migration).toContain(TABLE_POLICY_SQL.fixed_notes);
  });

  it("keeps the broken table deliberately permissive and the fixed table owner-only", () => {
    expect(TABLE_POLICY_SQL.broken_notes).toContain("using (true)");
    expect(TABLE_POLICY_SQL.fixed_notes).not.toContain("using (true)");
    expect(TABLE_POLICY_SQL.fixed_notes.match(/auth\.uid\(\)/g)).toHaveLength(5);
  });
});

describe("ownerOnlyFixSql", () => {
  it("drops the permissive policy and adds one policy per operation", () => {
    const sql = ownerOnlyFixSql("broken_notes");
    expect(sql).toContain('drop policy if exists "Anyone can do anything" on public.broken_notes');
    for (const op of ["select", "insert", "update", "delete"]) expect(sql).toContain(`for ${op} to authenticated`);
  });
});
