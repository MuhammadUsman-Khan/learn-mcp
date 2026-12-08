// Everything is rendered as React text, so a name full of HTML stays a name.
// No DOM here: the tests render this on its own.
import type { Order } from "../../src/shapes";

export const money = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

export function OrdersView({ orders }: { orders: Order[] }) {
  if (!orders.length) return <p className="muted">No orders match.</p>;
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">Date</th>
            <th scope="col">Customer</th>
            <th scope="col">Items</th>
            <th scope="col" className="num">Total (PKR)</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.order_no}>
              <td>{order.order_no}</td>
              <td>{order.order_date}</td>
              <td>{order.customer}</td>
              <td>{order.items.map((i) => `${i.quantity} × ${i.product}`).join(", ")}</td>
              <td className="num">{money(order.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
