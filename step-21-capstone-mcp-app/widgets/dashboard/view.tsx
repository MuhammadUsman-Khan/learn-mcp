// The KPI dashboard. No DOM here: the tests render this on its own.
import type { Dashboard } from "../../src/shapes";
import { StockView } from "../stock-table/view";

const money = (n: number, currency: string) => `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${currency}`;

export function DashboardView({ data }: { data: Dashboard }) {
  const k = data.kpis;
  const cards: [string, string][] = [
    ["Products", String(k.products)],
    ["Units on hand", String(k.units_on_hand)],
    ["Stock value", money(k.stock_value, data.currency)],
    ["Low stock", String(k.low_stock)],
    ["Out of stock", String(k.out_of_stock)],
    ["Open orders", String(k.open_orders)],
    ["Waiting for approval", String(k.pending_approval)],
  ];
  return (
    <>
      <h1>{data.title}</h1>
      <dl className="cards">
        {cards.map(([label, value]) => (
          <div className="card" key={label}>
            <dt className="muted">{label}</dt>
            <dd className="figure">{value}</dd>
          </div>
        ))}
      </dl>
      <section>
        <h2>Needs attention</h2>
        <StockView items={data.low_stock} />
      </section>
      <section>
        <h2>Open purchase orders</h2>
        {data.open_orders.length ? (
          <table>
            <tbody>
              {data.open_orders.map((o) => (
                <tr key={o.po_no}>
                  <td>{o.po_no}</td>
                  <td>{o.supplier}</td>
                  <td>{o.status.replace("_", " ")}</td>
                  <td className="num">{money(o.total, o.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No open purchase orders.</p>
        )}
      </section>
    </>
  );
}
