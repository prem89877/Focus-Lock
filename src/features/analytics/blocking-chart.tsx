import type { DayStats } from "../../services/insights.ts";
import { groupDays, periodLabel, type Grouping } from "../app/insights.ts";

/** Two series told apart by fill pattern as well as colour; every value is also in the table. */
export function BlockingChart({ days, grouping }: { days: DayStats[]; grouping: Grouping }) {
  const rows = groupDays(days, grouping);
  const max = Math.max(1, ...rows.flatMap((r) => [r.blockedAttempts, r.enforcementEvents]));
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return null;
  return (
    <figure className="chart-box">
      <figcaption className="row">
        <span className="key">Blocked attempts</span>
        <span className="key alt">Device-reported enforcement</span>
        <span className="muted">Tallest bar: {max}</span>
      </figcaption>
      <div className="chart" aria-hidden="true">
        {rows.map((row) => (
          <span
            key={row.date}
            title={`${periodLabel(row.date, grouping)}: ${row.blockedAttempts} attempts, ${row.enforcementEvents} enforcement`}
          >
            <i style={{ height: `${(row.blockedAttempts / max) * 100}%` }} />
            <i className="alt" style={{ height: `${(row.enforcementEvents / max) * 100}%` }} />
          </span>
        ))}
      </div>
      <div className="row between muted" aria-hidden="true">
        <span>{periodLabel(first.date, grouping)}</span>
        <span>{periodLabel(last.date, grouping)}</span>
      </div>
      <details>
        <summary>Show values as a table</summary>
        <div className="scroll">
          <table className="data">
            <thead>
              <tr>
                <th scope="col">Period</th>
                <th scope="col">Attempts</th>
                <th scope="col">Enforced</th>
                <th scope="col">Unlocks</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.date}>
                  <th scope="row">
                    {periodLabel(row.date, grouping)}
                    {grouping !== "day" && ` (${row.days} days in range)`}
                  </th>
                  <td>{row.blockedAttempts}</td>
                  <td>{row.enforcementEvents}</td>
                  <td>{row.approvedUnlocks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
