// Puts the library's parts on one screen, in the order the model asked for.
// A part type that is not listed here cannot be drawn: the schema refuses it.
import type { ReactNode } from "react";
import type { Dashboard, DashboardPart, OrderFormStart } from "../../src/shapes";
import { Chart, DraftOrder, Forecast, ImportStatus, KpiCards, OrderTable, ReportRun } from "../library/parts";

/** The form needs the live app connection, so the page hands it in. */
type Form = (start: OrderFormStart) => ReactNode;

function Part({ part, form }: { part: DashboardPart; form: Form }) {
  switch (part.type) {
    case "kpi":
      return <KpiCards part={part} />;
    case "chart":
      return <Chart part={part} />;
    case "table":
      return <OrderTable part={part} />;
    case "forecast":
      return <Forecast part={part} />;
    case "draft":
      return <DraftOrder part={part} />;
    case "import_status":
      return <ImportStatus part={part} />;
    case "report":
      return <ReportRun part={part} />;
    case "order_form":
      return form(part.form);
  }
}

export function DashboardView({ data, form }: { data: Dashboard; form: Form }) {
  return (
    <>
      <h1>{data.title}</h1>
      {data.parts.map((part, i) => (
        <section key={i}>
          <Part part={part} form={form} />
        </section>
      ))}
    </>
  );
}
