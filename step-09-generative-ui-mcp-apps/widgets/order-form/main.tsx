// The order form. It saves through create_order, called back through the host, so
// the server checks the caller's company and membership exactly as it does for
// the model.
import { useEffect, useId, useRef, useState } from "react";
import { OrderFormStart, OrderOptions, SavedOrder, type Order } from "../../src/shapes";
import { OrdersView } from "../orders-table/view";
import { mount, textOf, type Screen } from "../shared/widget";

type Line = { product: string; quantity: string };
type Status =
  | { is: "editing"; problem?: string }
  | { is: "saving" }
  | { is: "saved"; order: Order }
  | { is: "unclear" };

/** A text box whose suggestions come from list_order_options as the user types. */
function Suggest({ app, kind, value, onChange, label }: {
  app: Screen<unknown>["app"];
  kind: "customer" | "product";
  value: string;
  onChange: (value: string) => void;
  label: string;
}) {
  const [options, setOptions] = useState<{ value: string; label: string }[]>([]);
  const id = useId();

  useEffect(() => {
    let stale = false;
    // Wait for a pause in typing, so each key press is not a database query.
    const timer = setTimeout(async () => {
      try {
        const result = await app.callServerTool({
          name: "list_order_options",
          arguments: { kind, search: value.trim().slice(0, 120) },
        });
        const parsed = OrderOptions.safeParse(result.structuredContent);
        if (!stale && parsed.success) setOptions(parsed.data.options);
      } catch {
        // Suggestions are a help only: the name can still be typed in full.
      }
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [app, kind, value]);

  return (
    <>
      <input aria-label={label} placeholder={label} list={id} value={value} maxLength={120}
        onChange={(e) => onChange(e.target.value)} />
      <datalist id={id}>
        {options.map((o) => (
          <option key={o.value} value={o.value} label={o.label} />
        ))}
      </datalist>
    </>
  );
}

function OrderForm({ app, data }: Screen<OrderFormStart>) {
  const [customer, setCustomer] = useState(data.customer);
  const [date, setDate] = useState(data.today);
  const [lines, setLines] = useState<Line[]>(
    data.items.length
      ? data.items.map((i) => ({ product: i.product, quantity: String(i.quantity) }))
      : [{ product: "", quantity: "1" }],
  );
  const [status, setStatus] = useState<Status>({ is: "editing" });
  // State updates are not immediate, so a double click needs its own guard.
  const sending = useRef(false);

  if (!app.getHostCapabilities()?.serverTools) {
    return <p>This app does not let the form save. Tell the assistant the order in the chat instead.</p>;
  }
  if (status.is === "saved") {
    return (
      <>
        <h1 role="status">Order {status.order.order_no} saved</h1>
        <OrdersView orders={[status.order]} />
        <p className="muted">Ask for the form again to enter another order.</p>
      </>
    );
  }

  const change = (at: number, part: Partial<Line>) =>
    setLines(lines.map((line, i) => (i === at ? { ...line, ...part } : line)));

  async function save() {
    if (sending.current) return;
    const items = lines.map((l) => ({ product: l.product.trim(), quantity: Number(l.quantity) }));
    if (!customer.trim() || items.some((i) => !i.product || !Number.isInteger(i.quantity) || i.quantity < 1)) {
      return setStatus({ is: "editing", problem: "Give a customer, and a product and whole quantity on every line." });
    }
    sending.current = true;
    setStatus({ is: "saving" });
    try {
      const result = await app.callServerTool({
        name: "create_order",
        arguments: { customer: customer.trim(), order_date: date, items },
      });
      if (result.isError) {
        const problem = textOf(result);
        // Only a clear "not saved" may be tried again.
        if (!/nothing was saved|validation/i.test(problem)) return setStatus({ is: "unclear" });
        sending.current = false;
        return setStatus({ is: "editing", problem });
      }
      const { order } = SavedOrder.parse(result.structuredContent);
      setStatus({ is: "saved", order });
      // So the model knows, and does not record the same order a second time.
      if (app.getHostCapabilities()?.updateModelContext) {
        const note = `The user saved order ${order.order_no} with the order form. Do not record it again.`;
        await app.updateModelContext({ content: [{ type: "text", text: note }] }).catch(() => {});
      }
    } catch {
      // No answer: the order may or may not exist, and create_order is not
      // safe to repeat, so the button stays off.
      setStatus({ is: "unclear" });
    }
  }

  return (
    <>
      <h1>New order</h1>
      <fieldset disabled={status.is !== "editing"}>
        <label>
          Customer
          <Suggest app={app} kind="customer" label="Customer name or email" value={customer} onChange={setCustomer} />
        </label>
        <label>
          Order date
          <input type="date" value={date} max={data.today} onChange={(e) => setDate(e.target.value)} />
        </label>
        {lines.map((line, i) => (
          <div className="line" key={i}>
            <Suggest app={app} kind="product" label={`Product ${i + 1}`} value={line.product}
              onChange={(product) => change(i, { product })} />
            <input type="number" min="1" max="10000" aria-label={`Quantity ${i + 1}`} value={line.quantity}
              onChange={(e) => change(i, { quantity: e.target.value })} />
            <button type="button" aria-label={`Remove item ${i + 1}`} disabled={lines.length === 1}
              onClick={() => setLines(lines.filter((_, at) => at !== i))}>
              ×
            </button>
          </div>
        ))}
        {/* Plain buttons: a sandbox without allow-forms never fires submit. */}
        <div className="actions">
          <button type="button" disabled={lines.length >= 20}
            onClick={() => setLines([...lines, { product: "", quantity: "1" }])}>
            Add item
          </button>
          <button type="button" onClick={save}>
            {status.is === "saving" ? "Saving…" : "Save order"}
          </button>
        </div>
      </fieldset>
      <p className="muted">Prices come from the product list.</p>
      {status.is === "editing" && status.problem && <p className="error" role="alert">{status.problem}</p>}
      {status.is === "unclear" && (
        <p className="error" role="alert">
          The order could not be confirmed. Do not save it again: ask to see the latest orders first.
        </p>
      )}
    </>
  );
}

mount({ name: "stockroom-order-form", schema: OrderFormStart, view: OrderForm });
