import { Suggestions } from "../../src/shapes";
import { mount, textOf, type Screen } from "../shared/widget";
import { ReorderView } from "./view";

function Reorder({ app, data }: Screen<Suggestions>) {
  const canCall = Boolean(app.getHostCapabilities()?.serverTools);
  if (!canCall) return <p className="muted">This host cannot place orders from a screen. Ask in the chat instead.</p>;
  return (
    <ReorderView
      data={data}
      place={async (supplier, lines, key) => {
        const result = await app.callServerTool({
          name: "create_purchase_order",
          arguments: { supplier, lines, request_key: key },
        });
        // The server's own words: "403", "Limit of ..." and so on.
        if (result.isError) throw new Error(textOf(result));
        return textOf(result).split("\n")[1] ?? "Purchase order created.";
      }}
    />
  );
}

mount({ name: "stockroom-inventory-reorder-form", schema: Suggestions, view: Reorder });
