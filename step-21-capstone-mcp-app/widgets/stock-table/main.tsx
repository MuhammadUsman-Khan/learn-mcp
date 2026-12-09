import { useState } from "react";
import { StockList } from "../../src/shapes";
import { mount, textOf, type Screen } from "../shared/widget";
import { StockView } from "./view";

function StockTable({ app, data, args }: Screen<StockList>) {
  const [items, setItems] = useState(data.items);
  const [cursor, setCursor] = useState(data.nextCursor);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const canCall = Boolean(app.getHostCapabilities()?.serverTools);

  // The same tool with the same filters, one page further.
  async function more() {
    setBusy(true);
    setProblem("");
    try {
      const result = await app.callServerTool({ name: "list_stock", arguments: { ...args, cursor } });
      if (result.isError) return setProblem(textOf(result));
      const page = StockList.parse(result.structuredContent);
      setItems((shown) => [...shown, ...page.items]);
      setCursor(page.nextCursor);
    } catch {
      setProblem("The next page could not be loaded. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Stock levels</h1>
      <StockView items={items} />
      <p className="muted">
        {items.length} shown{cursor ? ", more available." : "."}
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

mount({ name: "stockroom-inventory-stock-table", schema: StockList, view: StockTable });
