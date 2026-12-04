import { cellStatus, findCell, OP_LABELS, OPS, ROLE_LABELS, ROLES, type CellResult, type TableName } from "./lib/matrix";

const STATUS_TEXT = { pass: "PASS", fail: "FAIL", error: "ERROR" } as const;

export function Matrix({ table, cells }: { table: TableName; cells: CellResult[] }) {
  return (
    <div className="matrix-wrap">
      <table className="matrix">
        <thead>
          <tr>
            <th scope="col">Role</th>
            {OPS.map((op) => (
              <th scope="col" key={op}>
                {OP_LABELS[op]}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROLES.map((role) => (
            <tr key={role}>
              <th scope="row">{ROLE_LABELS[role]}</th>
              {OPS.map((op) => {
                const cell = findCell(cells, table, role, op);
                if (!cell) return <td key={op} className="cell empty">-</td>;
                const status = cellStatus(cell);
                return (
                  <td key={op} className={`cell ${status}`} title={cell.evidence}>
                    <span className="status">{STATUS_TEXT[status]}</span>
                    <span className="detail">
                      expected <b>{cell.expected}</b>, got <b>{cell.actual}</b>
                    </span>
                    <span className="evidence">{cell.evidence}</span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
