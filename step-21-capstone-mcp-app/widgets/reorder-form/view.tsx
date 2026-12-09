// The reorder form: one block per supplier with editable quantities. It only
// calls create_purchase_order when the user presses a button. No DOM here: the
// tests render this on its own.
import { useState } from "react";
import type { Suggestions } from "../../src/shapes";

export type Place = (supplier: string, lines: { sku: string; quantity: number }[], key: string) => Promise<string>;

function SupplierBlock({ group, currency, place }: { group: Suggestions["suggestions"][number]; currency: string; place: Place }) {
  const [quantities, setQuantities] = useState<Record<string, number>>(
    Object.fromEntries(group.lines.map((l) => [l.sku, l.quantity])),
  );
  // One key per block, so pressing twice (or a retry) makes one order.
  const [key] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [message, setMessage] = useState("");
  const lines = group.lines.map((l) => ({ sku: l.sku, quantity: quantities[l.sku] ?? 0 })).filter((l) => l.quantity > 0);
  const total = group.lines.reduce((sum, l) => sum + (quantities[l.sku] ?? 0) * l.unit_cost, 0);

  async function submit() {
    setState("busy");
    setMessage("");
    try {
      setMessage(await place(group.supplier, lines, key));
      setState("done");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "The order could not be created.");
      setState("idle");
    }
  }

  return (
    <fieldset className="supplier" disabled={state !== "idle"}>
      <h2>
        {group.supplier} <span className="muted">(lead time {group.lead_time_days} days)</span>
      </h2>
      {group.lines.map((l) => (
        <div className="line" key={l.sku}>
          <span>
            {l.sku} {l.name} <span className="muted">(on hand {l.on_hand}, on order {l.on_order})</span>
          </span>
          <input
            type="number"
            min={0}
            max={100000}
            aria-label={`Quantity of ${l.sku}`}
            value={quantities[l.sku] ?? 0}
            onChange={(e) => setQuantities({ ...quantities, [l.sku]: Math.max(0, Math.min(100000, Math.floor(Number(e.target.value) || 0))) })}
          />
          <span className="num">{((quantities[l.sku] ?? 0) * l.unit_cost).toFixed(2)}</span>
        </div>
      ))}
      <div className="actions">
        <strong>
          Total {total.toFixed(2)} {currency}
        </strong>
        <button type="button" onClick={submit} disabled={!lines.length}>
          {state === "busy" ? "Creating…" : state === "done" ? "Created" : "Create purchase order"}
        </button>
      </div>
      {message && <p className={state === "done" ? "muted" : "error"} role="status">{message}</p>}
    </fieldset>
  );
}

export function ReorderView({ data, place }: { data: Suggestions; place: Place }) {
  if (!data.suggestions.length) return <p className="muted">Nothing needs reordering right now.</p>;
  return (
    <>
      <h1>Suggested purchase orders</h1>
      <p className="muted">Change a quantity or set it to 0 to leave a product out. Orders wait for a manager's approval.</p>
      {data.suggestions.map((g) => (
        <SupplierBlock key={g.supplier} group={g} currency={data.currency} place={place} />
      ))}
    </>
  );
}
