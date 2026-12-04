import { describe, expect, it } from "vitest";
import {
  allCombinations,
  cellStatus,
  expectedAccess,
  failuresOf,
  findCell,
  isLeak,
  OPS,
  summarize,
  type CellResult,
} from "../src/lib/matrix";

function cell(partial: Partial<CellResult>): CellResult {
  return { table: "broken_notes", role: "anon", op: "read", expected: "denied", actual: "denied", evidence: "", ...partial };
}

describe("expectedAccess", () => {
  it("allows only the owner for every operation", () => {
    for (const op of OPS) {
      expect(expectedAccess("userA", op)).toBe("allowed");
      expect(expectedAccess("userB", op)).toBe("denied");
      expect(expectedAccess("anon", op)).toBe("denied");
    }
  });
});

describe("cellStatus", () => {
  it("passes when actual matches expected", () => {
    expect(cellStatus({ expected: "denied", actual: "denied" })).toBe("pass");
    expect(cellStatus({ expected: "allowed", actual: "allowed" })).toBe("pass");
  });

  it("fails in both directions", () => {
    expect(cellStatus({ expected: "denied", actual: "allowed" })).toBe("fail");
    expect(cellStatus({ expected: "allowed", actual: "denied" })).toBe("fail");
  });

  it("reports errors separately", () => {
    expect(cellStatus({ expected: "denied", actual: "error" })).toBe("error");
  });
});

describe("isLeak", () => {
  it("is true only when a denied request got through", () => {
    expect(isLeak({ expected: "denied", actual: "allowed" })).toBe(true);
    expect(isLeak({ expected: "allowed", actual: "denied" })).toBe(false);
    expect(isLeak({ expected: "denied", actual: "error" })).toBe(false);
  });
});

describe("summarize and failuresOf", () => {
  const cells = [
    cell({ role: "anon", op: "read", actual: "allowed" }),
    cell({ role: "userA", op: "read", expected: "allowed", actual: "denied" }),
    cell({ role: "userB", op: "read", actual: "denied" }),
    cell({ role: "userB", op: "update", actual: "error" }),
    cell({ table: "fixed_notes", role: "anon", op: "read", actual: "allowed" }),
  ];

  it("counts only the requested table", () => {
    expect(summarize("broken_notes", cells)).toEqual({
      table: "broken_notes",
      total: 4,
      passed: 1,
      failed: 2,
      errors: 1,
      leaks: 1,
    });
    expect(summarize("fixed_notes", cells).total).toBe(1);
  });

  it("lists failures but not errors", () => {
    const failures = failuresOf("broken_notes", cells);
    expect(failures.map((f) => `${f.role}:${f.op}`)).toEqual(["anon:read", "userA:read"]);
  });

  it("finds a cell by coordinates", () => {
    expect(findCell(cells, "broken_notes", "userB", "update")?.actual).toBe("error");
    expect(findCell(cells, "fixed_notes", "userB", "update")).toBeUndefined();
  });
});

describe("allCombinations", () => {
  it("covers 2 tables x 3 roles x 4 operations once each", () => {
    const combos = allCombinations();
    expect(combos).toHaveLength(24);
    expect(new Set(combos.map((c) => `${c.table}|${c.role}|${c.op}`)).size).toBe(24);
  });
});
