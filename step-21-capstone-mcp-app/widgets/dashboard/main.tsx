import { Dashboard } from "../../src/shapes";
import { mount, type Screen } from "../shared/widget";
import { DashboardView } from "./view";

mount({
  name: "stockroom-inventory-dashboard",
  schema: Dashboard,
  view: ({ data }: Screen<Dashboard>) => <DashboardView data={data} />,
});
