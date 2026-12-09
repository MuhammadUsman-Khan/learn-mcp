// The widget library. Every part takes `part`, the server's checked data for it,
// and renders everything as React text. Colours come from the shared styles, so
// all parts follow the host's theme. No DOM here: the tests render these alone.
import type { DashboardPart } from "../../src/shapes";
import { money, OrdersView } from "../orders-table/view";
import { ChartView } from "../sales-chart/view";

type PartOf<T extends DashboardPart["type"]> = Extract<DashboardPart, { type: T }>;

const LABELS = { revenue: "Revenue (PKR)", orders: "Orders", units: "Units", average_order_value: "Average order (PKR)" };
const during = (from: string | null, to: string | null) =>
  from || to ? `${from ?? "start"} to ${to ?? "now"}` : "All time";

function change(value: number, previous: number | null): string {
  if (previous === null) return "";
  if (previous === 0) return "Nothing before to compare";
  const percent = Math.round(((value - previous) / previous) * 1000) / 10;
  return `${percent > 0 ? "▲" : percent < 0 ? "▼" : "="} ${Math.abs(percent)}% (was ${money(previous)})`;
}

export function KpiCards({ part }: { part: PartOf<"kpi"> }) {
  return (
    <>
      <h2>{during(part.from, part.to)}</h2>
      <dl className="cards">
        {part.cards.map((card) => (
          <div className="card" key={card.metric}>
            <dt className="muted">{LABELS[card.metric]}</dt>
            <dd className="figure">{money(card.value)}</dd>
            {card.previous !== null && <dd className="muted">{change(card.value, card.previous)}</dd>}
          </div>
        ))}
      </dl>
      {part.previousFrom && <p className="muted">Compared with {during(part.previousFrom, part.previousTo)}.</p>}
    </>
  );
}

export function Chart({ part }: { part: PartOf<"chart"> }) {
  return (
    <>
      <p className="muted">{during(part.from, part.to)}</p>
      <ChartView data={part.summary} />
    </>
  );
}

export function OrderTable({ part }: { part: PartOf<"table"> }) {
  return (
    <>
      <h2>Newest orders, {during(part.from, part.to)}</h2>
      <OrdersView orders={part.orders} />
      {part.more && <p className="muted">More orders match. Ask to list them all.</p>}
    </>
  );
}

export function Forecast({ part }: { part: PartOf<"forecast"> }) {
  const rows = [
    ...part.history.map((m) => ({ ...m, kind: "Actual" })),
    ...part.projected.map((m) => ({ ...m, kind: "Projected" })),
  ];
  const largest = Math.max(1, ...rows.map((r) => r.revenue));
  return (
    <>
      <h2>Revenue forecast (PKR)</h2>
      <table>
        <tbody>
          {rows.map((row) => (
            <tr key={row.month} className={row.kind === "Projected" ? "projected" : undefined}>
              <th scope="row">{row.month}</th>
              <td>{row.kind}</td>
              <td className="wide">
                <span className="bar" style={{ width: `${(row.revenue / largest) * 100}%` }} />
              </td>
              <td className="num">{money(row.revenue)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted">{part.note}</p>
    </>
  );
}

export function DraftOrder({ part: { draft } }: { part: PartOf<"draft"> }) {
  return (
    <>
      <h2>Your draft order</h2>
      {draft.state === "empty" ? (
        <p className="muted">The draft is empty.</p>
      ) : (
        <>
          <p>For {draft.customer}. Not saved as an order yet.</p>
          <ul>
            {draft.items.map((item) => (
              <li key={item.product}>
                {item.quantity} × {item.product}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

export function ImportStatus({ part: { latest } }: { part: PartOf<"import_status"> }) {
  return (
    <>
      <h2>Your latest import</h2>
      {!latest ? (
        <p className="muted">No bulk imports yet.</p>
      ) : (
        <>
          <p>
            {latest.state}: {latest.rowsDone} of {latest.totalRows} rows done, {latest.rowsFailed} failed.
          </p>
          <progress max={latest.totalRows} value={latest.rowsDone + latest.rowsFailed} aria-label="Rows processed" />
        </>
      )}
    </>
  );
}

export function ReportRun({ part: { latest } }: { part: PartOf<"report"> }) {
  return (
    <>
      <h2>Sales report</h2>
      {!latest ? (
        <p className="muted">There is no report run to show.</p>
      ) : (
        <>
          <p>
            {latest.from} to {latest.to}: {latest.state.replaceAll("_", " ")}. {latest.currentStep}.
          </p>
          {latest.reason && <p>{latest.reason}</p>}
          {latest.totals && (
            <p>
              {money(latest.totals.revenue)} PKR from {money(latest.totals.orders)} orders.
            </p>
          )}
        </>
      )}
    </>
  );
}
