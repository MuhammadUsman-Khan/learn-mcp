// Everything is rendered as React text, so a product name full of HTML stays a name.
// No DOM here: the tests render this on its own.
import type { StockRow } from "../../src/shapes";

export function StockView({ items }: { items: StockRow[] }) {
  if (!items.length) return <p className="muted">No products match.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">SKU</th>
            <th scope="col">Product</th>
            <th scope="col" className="num">On hand</th>
            <th scope="col" className="num">On order</th>
            <th scope="col" className="num">Reorder at</th>
            <th scope="col">Status</th>
            <th scope="col">Supplier</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.sku}>
              <td>{r.sku}</td>
              <td>{r.name}</td>
              <td className="num">{r.on_hand} {r.unit}</td>
              <td className="num">{r.on_order}</td>
              <td className="num">{r.reorder_point}</td>
              <td><span className={`badge ${r.status}`}>{r.status === "ok" ? "OK" : r.status === "low" ? "Low" : "Out"}</span></td>
              <td>{r.supplier ?? "none"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
