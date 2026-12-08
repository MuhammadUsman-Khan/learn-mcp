// Horizontal bars in plain SVG, with the same figures in a table for screen
// readers and exact values. No DOM here: the tests render this on its own.
import type { SalesSummary } from "../../src/shapes";
import { money } from "../orders-table/view";

const ROW = 24;
const LABEL = 190;
const BAR = 300;

export function ChartView({ data }: { data: SalesSummary }) {
  // Months arrive newest first. A chart reads from oldest to newest.
  const rows = data.group_by === "month" ? [...data.rows].reverse() : data.rows;
  const bars = rows.map((row) => ({
    label: String(row[data.group_by] ?? "none"),
    orders: Number(row.orders ?? 0),
    units: Number(row.units ?? 0),
    revenue: Number(row.revenue ?? 0),
  }));
  const largest = Math.max(1, ...bars.map((b) => b.revenue));
  return (
    <>
      <h1>Revenue by {data.group_by} (PKR)</h1>
      <p>
        All matching sales: {money(data.totals.revenue)} PKR from {money(data.totals.orders)} orders,{" "}
        {money(data.totals.units)} units.
      </p>
      {data.truncated && (
        <p className="muted">
          Showing {bars.length} of {data.groups} groups.
        </p>
      )}
      {!bars.length && <p className="muted">No sales match.</p>}
      {bars.length > 0 && (
        <>
          <svg viewBox={`0 0 ${LABEL + BAR + 100} ${bars.length * ROW}`} aria-hidden="true" fontSize="12">
            {bars.map((bar, i) => {
              const width = (Math.max(0, bar.revenue) / largest) * BAR;
              return (
                <g key={i} transform={`translate(0 ${i * ROW})`}>
                  <text x="0" y="16">
                    {bar.label.length > 28 ? `${bar.label.slice(0, 27)}…` : bar.label}
                  </text>
                  <rect x={LABEL} y="5" width={width} height="14" rx="2" />
                  <text x={LABEL + width + 6} y="16">{money(bar.revenue)}</text>
                </g>
              );
            })}
          </svg>
          <details>
            <summary>Figures as a table</summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">{data.group_by}</th>
                    <th scope="col" className="num">Orders</th>
                    <th scope="col" className="num">Units</th>
                    <th scope="col" className="num">Revenue (PKR)</th>
                  </tr>
                </thead>
                <tbody>
                  {bars.map((bar, i) => (
                    <tr key={i}>
                      <td>{bar.label}</td>
                      <td className="num">{money(bar.orders)}</td>
                      <td className="num">{money(bar.units)}</td>
                      <td className="num">{money(bar.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </>
  );
}
