import { Dashboard } from "../../src/shapes";
import { OrderForm } from "../library/order-form";
import { mount, type Screen } from "../shared/widget";
import { DashboardView } from "./view";

function Page({ app, data, args }: Screen<Dashboard>) {
  return <DashboardView data={data} form={(start) => <OrderForm app={app} data={start} args={args} />} />;
}

mount({ name: "stockroom-dashboard", schema: Dashboard, view: Page });
