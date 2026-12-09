import { PurchaseOrder } from "../../src/shapes";
import { mount, type Screen } from "../shared/widget";
import { PoView } from "./view";

mount({
  name: "stockroom-inventory-po-card",
  schema: PurchaseOrder,
  view: ({ data }: Screen<PurchaseOrder>) => <PoView order={data} />,
});
