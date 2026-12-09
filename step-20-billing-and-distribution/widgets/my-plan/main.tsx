import { MyPlan } from "../../src/shapes";
import { mount, type Screen } from "../shared/widget";
import { PlanView } from "./view";

function Plan({ app, data }: Screen<MyPlan>) {
  // The host opens the page in the browser. No payment form exists in here.
  return <PlanView data={data} open={(url) => void app.openLink({ url })} />;
}

mount({ name: "stockroom-my-plan", schema: MyPlan, view: Plan });
