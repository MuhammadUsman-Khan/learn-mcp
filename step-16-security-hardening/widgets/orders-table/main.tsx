import { useState } from "react";
import { OrderList } from "../../src/shapes";
import { mount, textOf, type Screen } from "../shared/widget";
import { OrdersView } from "./view";

function OrdersTable({ app, data, args }: Screen<OrderList>) {
  const [orders, setOrders] = useState(data.orders);
  const [cursor, setCursor] = useState(data.nextCursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const canCall = Boolean(app.getHostCapabilities()?.serverTools);

  // The same tool with the same filters, one page further.
  async function more() {
    setBusy(true);
    setProblem("");
    try {
      const result = await app.callServerTool({ name: "list_orders", arguments: { ...args, cursor } });
      if (result.isError) return setProblem(textOf(result));
      const page = OrderList.parse(result.structuredContent);
      setOrders((shown) => [...shown, ...page.orders]);
      setCursor(page.nextCursor);
    } catch {
      setProblem("The next page could not be loaded. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Orders</h1>
      <OrdersView orders={orders} />
      <p className="muted">
        {orders.length} shown{cursor ? ", more available." : "."}
      </p>
      {problem && <p className="error" role="alert">{problem}</p>}
      {cursor && canCall && (
        <button type="button" onClick={more} disabled={busy}>
          {busy ? "Loading…" : "Load more"}
        </button>
      )}
    </>
  );
}

mount({ name: "stockroom-orders-table", schema: OrderList, view: OrdersTable });
