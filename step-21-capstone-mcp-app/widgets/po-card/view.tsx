// A purchase order as a card. No DOM here: the tests render this on its own.
import type { PurchaseOrder } from "../../src/shapes";

const LABEL = { pending_approval: "Waiting for approval", approved: "Approved", received: "Received", cancelled: "Cancelled" } as const;

export function PoView({ order }: { order: PurchaseOrder }) {
  return (
    <>
      <h1>
        {order.po_no} <span className="badge">{LABEL[order.status]}</span>
      </h1>
      <p>
        Supplier: <strong>{order.supplier}</strong>
      </p>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">SKU</th>
              <th scope="col">Product</th>
              <th scope="col" className="num">Qty</th>
              <th scope="col" className="num">Unit cost</th>
              <th scope="col" className="num">Line</th>
            </tr>
          </thead>
          <tbody>
            {order.lines.map((l) => (
              <tr key={l.sku}>
                <td>{l.sku}</td>
                <td>{l.name}</td>
                <td className="num">{l.quantity}</td>
                <td className="num">{l.unit_cost.toFixed(2)}</td>
                <td className="num">{(l.quantity * l.unit_cost).toFixed(2)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        <strong>Total: {order.total.toFixed(2)} {order.currency}</strong>
      </p>
      <p className="muted">
        Created {order.created_at.slice(0, 10)}
        {order.approved_at ? `, approved ${order.approved_at.slice(0, 10)}` : ""}
        {order.received_at ? `, received ${order.received_at.slice(0, 10)}` : ""}.
      </p>
      {order.note && <p className="muted">Note: {order.note}</p>}
    </>
  );
}
