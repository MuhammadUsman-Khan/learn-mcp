// Progress of one report run, then the report. The state is read with the plain
// get_report_status tool, so the screen works with and without Tasks.
import { useEffect, useState } from "react";
import { z } from "zod";
import { mount, textOf, type Screen } from "../shared/widget";

const Figures = z.object({ orders: z.number(), units: z.number(), revenue: z.number() });
const Status = z.object({
  runId: z.string(),
  from: z.string(),
  to: z.string(),
  state: z.string(),
  currentStep: z.string(),
  reason: z.string().nullable(),
  report: z
    .object({
      totals: Figures,
      months: z.array(Figures.extend({ month: z.string() })),
      products: z.array(Figures.extend({ name: z.string() })),
    })
    .nullable(),
});
type Status = z.infer<typeof Status>;
// A start tool gives only the run ID; a completed task gives the whole status.
const Result = z.looseObject({ runId: z.string() });

const POLL_MS = 3000;
const MAX_POLLS = 100; // about five minutes
const LABELS: Record<string, string> = {
  running: "Building",
  input_required: "Waiting for your confirmation",
  awaiting_approval: "Built, waiting for an admin's approval",
  published: "Published",
  refused: "Refused",
  expired: "Expired",
  failed: "Failed",
  cancelled: "Cancelled",
};
const moving = (state: string) => state === "running" || state === "input_required";

function monthsIn(from: string, to: string): number {
  const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5));
  return index(to) - index(from) + 1;
}

function TaskStatus({ app, data }: Screen<z.infer<typeof Result>>) {
  const [status, setStatus] = useState<Status | undefined>(() => Status.safeParse(data).data);
  const [problem, setProblem] = useState("");
  const [polls, setPolls] = useState(0);
  const canCall = Boolean(app.getHostCapabilities()?.serverTools);
  const going = canCall && !problem && polls < MAX_POLLS && (!status || moving(status.state));

  useEffect(() => {
    if (!going) return;
    const timer = setTimeout(
      async () => {
        try {
          const result = await app.callServerTool({ name: "get_report_status", arguments: { run_id: data.runId } });
          if (result.isError) return setProblem(textOf(result));
          setStatus(Status.parse(result.structuredContent));
          setPolls((n) => n + 1);
        } catch {
          setProblem("The progress could not be loaded. Ask in the chat to check the report.");
        }
      },
      polls ? POLL_MS : 0,
    );
    return () => clearTimeout(timer);
  }, [app, data.runId, going, polls]);

  // The month being read is the real progress of the job.
  const month = Number(/^read-month-(\d+)$/.exec(status?.currentStep ?? "")?.[1] ?? 0);
  const total = status ? monthsIn(status.from, status.to) : 0;
  const report = status?.report;

  return (
    <>
      <h1>Sales report{status ? ` ${status.from} to ${status.to}` : ""}</h1>
      <p role="status">{status ? (LABELS[status.state] ?? status.state) : "Started"}</p>
      {status?.state === "running" && (
        <p>
          <progress value={month} max={total} /> {month ? `Month ${month} of ${total}` : status.currentStep}
        </p>
      )}
      {status?.reason && <p className="muted">{status.reason}</p>}
      {report && (
        <>
          <p>
            {report.totals.orders} orders, {report.totals.units} units, revenue PKR {report.totals.revenue.toLocaleString()}
          </p>
          <table>
            <thead>
              <tr>
                <th>Month</th>
                <th>Orders</th>
                <th>Revenue</th>
              </tr>
            </thead>
            <tbody>
              {report.months.map((m) => (
                <tr key={m.month}>
                  <td>{m.month}</td>
                  <td>{m.orders}</td>
                  <td>{m.revenue.toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted">Top products: {report.products.map((p) => p.name).join(", ") || "none"}</p>
        </>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
      {!canCall && !report && <p className="muted">Ask in the chat to check the report.</p>}
    </>
  );
}

mount({ name: "stockroom-task-status", schema: Result, view: TaskStatus });
