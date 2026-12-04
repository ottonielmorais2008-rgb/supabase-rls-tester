export const ROLES = ["anon", "userA", "userB"] as const;
export const OPS = ["read", "insert", "update", "delete"] as const;
export const TABLES = ["broken_notes", "fixed_notes"] as const;

export type Role = (typeof ROLES)[number];
export type Op = (typeof OPS)[number];
export type TableName = (typeof TABLES)[number];
export type Access = "allowed" | "denied";
export type Outcome = Access | "error";

export const ROLE_LABELS: Record<Role, string> = {
  anon: "Anonymous",
  userA: "User A (owner)",
  userB: "User B (other user)",
};

export const OP_LABELS: Record<Op, string> = {
  read: "Read A's note",
  insert: "Insert a note owned by A",
  update: "Update A's note",
  delete: "Delete A's note",
};

export const TABLE_LABELS: Record<TableName, string> = {
  broken_notes: "broken_notes (misconfigured)",
  fixed_notes: "fixed_notes (owner-only)",
};

/**
 * Owner-only access: every test targets a note owned by user A.
 * Only user A may touch it; anonymous visitors and user B must be denied.
 */
export function expectedAccess(role: Role, _op: Op): Access {
  return role === "userA" ? "allowed" : "denied";
}

export interface CellResult {
  table: TableName;
  role: Role;
  op: Op;
  expected: Access;
  actual: Outcome;
  /** Short, human-readable evidence, e.g. "HTTP 403 (42501)" or "HTTP 200, 0 rows". */
  evidence: string;
}

export type CellStatus = "pass" | "fail" | "error";

export function cellStatus(cell: Pick<CellResult, "expected" | "actual">): CellStatus {
  if (cell.actual === "error") return "error";
  return cell.actual === cell.expected ? "pass" : "fail";
}

/** A failure that lets someone in who should be kept out is a data leak. */
export function isLeak(cell: Pick<CellResult, "expected" | "actual">): boolean {
  return cell.expected === "denied" && cell.actual === "allowed";
}

export interface TableSummary {
  table: TableName;
  total: number;
  passed: number;
  failed: number;
  errors: number;
  leaks: number;
}

export function summarize(table: TableName, cells: CellResult[]): TableSummary {
  const own = cells.filter((cell) => cell.table === table);
  const statuses = own.map(cellStatus);
  return {
    table,
    total: own.length,
    passed: statuses.filter((s) => s === "pass").length,
    failed: statuses.filter((s) => s === "fail").length,
    errors: statuses.filter((s) => s === "error").length,
    leaks: own.filter(isLeak).length,
  };
}

export function failuresOf(table: TableName, cells: CellResult[]): CellResult[] {
  return cells.filter((cell) => cell.table === table && cellStatus(cell) === "fail");
}

export function findCell(cells: CellResult[], table: TableName, role: Role, op: Op): CellResult | undefined {
  return cells.find((cell) => cell.table === table && cell.role === role && cell.op === op);
}

/** Every (table, role, op) combination, in display order. */
export function allCombinations(): { table: TableName; role: Role; op: Op }[] {
  return TABLES.flatMap((table) => ROLES.flatMap((role) => OPS.map((op) => ({ table, role, op }))));
}
