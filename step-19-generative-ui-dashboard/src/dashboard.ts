// show_dashboard: the model composes a screen from approved parts. It chooses the
// parts and their filters; it never supplies figures, markup or ids. Each part is
// read from the store that holds it, under the caller's company and user.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Query } from "./db";
import { forecast, HISTORY_MONTHS } from "./forecast";
import { latestImport } from "./imports/tools";
import { orderLine, readOrders, today } from "./orders";
import { PERIODS, previousOf, rangeFor } from "./period";
import { LINES_BETWEEN, REVENUE } from "./questions";
import { failed, READ_ONLY, rowLines, text, UNAVAILABLE, withDatabase } from "./reply";
import type { ReportParams } from "./reports/shapes";
import { find, settled, statusResult } from "./reports/tools";
import { Dashboard, GroupBy, Metric, type DashboardPart } from "./shapes";
import { readSummary } from "./summary";
import type { Tenant } from "./tenant/context";
import { userStateOf } from "./tenant/user-state";
import { SCREENS } from "./widgets";

const name = z.string().trim().min(1).max(120);
const date = z.iso.date().optional();
const when = {
  period: z
    .enum(PERIODS)
    .default("all")
    .describe("A calendar period, worked out by the server. Use custom, with from and to, for anything else"),
  from: date.describe("Only with period custom: first day, YYYY-MM-DD"),
  to: date.describe("Only with period custom: last day, YYYY-MM-DD"),
};

// Strict everywhere: a part or field that is not listed here is refused, not ignored.
const Part = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("kpi"),
      metrics: z.array(Metric).min(1).max(4).default(["revenue", "orders", "units"]),
      compare: z.boolean().default(true).describe("Also show the period before"),
      ...when,
    })
    .describe("KPI cards: headline numbers. For 'how did we do', 'what is our revenue', 'compared with before'"),
  z
    .strictObject({
      type: z.literal("chart"),
      group_by: GroupBy,
      limit: z.number().int().min(1).max(24).default(8),
      ...when,
    })
    .describe("Bar chart: a trend by month, or a ranking of products or customers"),
  z
    .strictObject({
      type: z.literal("table"),
      customer: name.optional().describe("The customer's exact name or email"),
      product: name.optional().describe("The exact product name"),
      limit: z.number().int().min(1).max(15).default(5),
      ...when,
    })
    .describe("Table of the newest individual orders. For 'which orders', 'the latest orders'"),
  z
    .strictObject({ type: z.literal("forecast"), months: z.number().int().min(1).max(6).default(3) })
    .describe("Revenue projection from recent months. For 'forecast', 'what will we sell', 'where are we heading'"),
  z.strictObject({ type: z.literal("draft") }).describe("The user's own unsaved draft order"),
  z.strictObject({ type: z.literal("import_status") }).describe("The user's latest bulk CSV import"),
  z.strictObject({ type: z.literal("report") }).describe("The latest sales report run the user may see"),
  z
    .strictObject({
      type: z.literal("order_form"),
      customer: name.optional(),
      items: z
        .array(z.strictObject({ product: name, quantity: z.number().int().min(1).max(10_000) }))
        .max(20)
        .optional(),
    })
    .describe("A form in which the user enters and saves a new order themselves"),
]);
type Part = z.infer<typeof Part>;

export const DashboardInput = z.strictObject({
  title: z.string().trim().min(1).max(80).default("Sales dashboard").describe("A short heading for the screen"),
  parts: z.array(Part).min(1).max(6).describe("What to show, top to bottom. Only the parts the question needs"),
});

const PART_TOTALS = `SELECT count(DISTINCT o.order_id)::int AS orders, coalesce(sum(i.quantity), 0)::int AS units,
    coalesce(${REVENUE}, 0) AS revenue ${LINES_BETWEEN}`;
const MONTHLY = `SELECT to_char(o.order_date, 'YYYY-MM') AS month, ${REVENUE} AS revenue ${LINES_BETWEEN}
  GROUP BY 1 ORDER BY 1`;

type Totals = { orders: number; units: number; revenue: number };

const valueOf = (totals: Totals, metric: z.infer<typeof Metric>) =>
  metric === "average_order_value"
    ? totals.orders
      ? Math.round((totals.revenue / totals.orders) * 100) / 100
      : 0
    : totals[metric];

/** The parts that come from Neon, all read in one transaction. Null: not one of them. */
async function fromDatabase(query: Query, orgId: string, part: Part, now: string): Promise<DashboardPart | null> {
  if (part.type === "forecast") {
    const start = new Date(`${now.slice(0, 7)}-01T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() - HISTORY_MONTHS);
    const sales = await query<{ month: string; revenue: number }>(MONTHLY, [orgId, start.toISOString().slice(0, 10), now]);
    return { type: "forecast", ...forecast(sales, now, part.months) };
  }
  if (part.type !== "kpi" && part.type !== "chart" && part.type !== "table") return null;
  const range = rangeFor(part.period, now, part.from, part.to);
  if (part.type === "chart") {
    const summary = await readSummary(query, orgId, part.group_by, range.from, range.to, part.limit);
    return { type: "chart", ...range, summary };
  }
  if (part.type === "table") {
    const filters = { ...range, customer: part.customer ?? null, product: part.product ?? null };
    const { orders, nextCursor } = await readOrders(query, orgId, filters, null, part.limit);
    return { type: "table", ...range, orders, more: nextCursor !== null };
  }
  const before = part.compare ? previousOf(part.period, range) : null;
  const [current] = await query<Totals>(PART_TOTALS, [orgId, range.from, range.to]);
  const [previous] = before ? await query<Totals>(PART_TOTALS, [orgId, before.from, before.to]) : [];
  return {
    type: "kpi",
    ...range,
    previousFrom: before?.from ?? null,
    previousTo: before?.to ?? null,
    cards: part.metrics.map((metric) => ({
      metric,
      value: valueOf(current!, metric),
      previous: previous ? valueOf(previous, metric) : null,
    })),
  };
}

/** The parts that come from elsewhere. Null: that store could not be read. */
async function fromElsewhere(tenant: Tenant, workflow: Workflow<ReportParams>, part: Part, now: string): Promise<DashboardPart | null> {
  switch (part.type) {
    case "draft": {
      // The caller's own Durable Object, named from the token.
      const draft = await userStateOf(tenant).view();
      return {
        type: "draft",
        draft: draft
          ? { customer: draft.customer, items: draft.items, state: draft.state, expiresAt: new Date(draft.expiresAt).toISOString() }
          : { customer: null, items: [], state: "empty", expiresAt: null },
      };
    }
    case "import_status": {
      const found = await latestImport(tenant, null);
      if (!found) return null;
      const s = found.status;
      return {
        type: "import_status",
        latest: s && {
          state: s.state,
          totalRows: s.totalRows,
          rowsDone: s.rowsDone,
          rowsFailed: s.rowsFailed,
          rowsNotProcessed: s.rowsNotProcessed,
        },
      };
    }
    case "report": {
      // The same rule as get_report_status: your own runs, or any as an admin.
      const found = await find(tenant, null);
      if (!found) return null;
      const r = found.row && statusResult(await settled(workflow, found.row)).structuredContent;
      return {
        type: "report",
        latest: r && {
          runId: r.runId,
          from: r.from,
          to: r.to,
          state: r.state,
          currentStep: r.currentStep,
          reason: r.reason,
          totals: r.report?.totals ?? null,
        },
      };
    }
    case "order_form":
      // Only what the caller sent: nothing is looked up. create_order checks it all.
      return { type: "order_form", form: { today: now, customer: part.customer ?? "", items: part.items ?? [] } };
    default:
      return null;
  }
}

const during = (p: { from: string | null; to: string | null }) =>
  p.from || p.to ? `${p.from ?? "the start"} to ${p.to ?? "now"}` : "all time";

/** The same figures as text: the model sees no screen, and some clients draw none. */
function lines(part: DashboardPart): string[] {
  switch (part.type) {
    case "kpi":
      return [
        `KPIs, ${during(part)}${part.previousFrom ? `, against ${part.previousFrom} to ${part.previousTo}` : ""}:`,
        ...part.cards.map((c) => `- ${c.metric}: ${c.value}${c.previous === null ? "" : ` (before: ${c.previous})`}`),
      ];
    case "chart": {
      const { summary } = part;
      return [
        `Sales by ${summary.group_by}, ${during(part)}. ${summary.totals.orders} orders, revenue ${summary.totals.revenue}.`,
        ...rowLines(summary.rows),
        ...(summary.truncated ? [`Showing ${summary.rows.length} of ${summary.groups} groups.`] : []),
      ];
    }
    case "table":
      return [
        `Newest orders, ${during(part)}:`,
        ...(part.orders.length ? part.orders.map(orderLine) : ["- no orders match"]),
        ...(part.more ? ["There are more: list_orders pages through them."] : []),
      ];
    case "forecast":
      return ["Revenue so far:", ...rowLines(part.history), "Projected:", ...rowLines(part.projected), part.note];
    case "draft":
      return part.draft.state === "empty"
        ? ["Draft order: empty."]
        : [
            `Draft order for ${part.draft.customer}, not saved as an order:`,
            ...part.draft.items.map((i) => `- ${i.quantity} x ${i.product}`),
          ];
    case "import_status": {
      const i = part.latest;
      return [
        i
          ? `Latest import: ${i.state}, ${i.rowsDone} of ${i.totalRows} rows done, ${i.rowsFailed} failed.`
          : "You have no bulk imports.",
      ];
    }
    case "report": {
      const r = part.latest;
      return [
        r
          ? `Latest report, ${r.from} to ${r.to}: ${r.state}. ${r.currentStep}.${r.totals ? ` Revenue ${r.totals.revenue}.` : ""}`
          : "There is no report run you can see.",
      ];
    }
    case "order_form":
      return ["Order form shown. Nothing is saved until the user submits it, so do not call create_order for it."];
  }
}

export function registerDashboardTool(server: McpServer, tenant: Tenant, workflow: Workflow<ReportParams>): void {
  registerAppTool(
    server,
    "show_dashboard",
    {
      title: "Show a dashboard",
      description:
        "Build one screen from the parts that answer the user's question: kpi cards, chart, order table, forecast, draft order, import status, report run and order form. Use it when the question needs a headline, a comparison, a forecast or more than one view ('how did we do last quarter?', 'show me the forecast', 'my draft and my import'), and make one call with all the parts. For a single chart use get_sales_summary, and for just a list of orders use list_orders. The server fills in every figure (amounts in PKR) for your own company; quote them as returned. The user sees the screen, so reply with the takeaway, not a copy of it.",
      inputSchema: DashboardInput,
      outputSchema: Dashboard,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: SCREENS.dashboard.uri } },
    },
    async ({ title, parts }) => {
      for (const part of parts) {
        if (!("period" in part)) continue;
        if (part.period !== "custom" && (part.from || part.to)) return failed("Give from and to only with period custom.");
        if (part.period === "custom" && !part.from && !part.to) return failed("Period custom needs from or to.");
        if (part.from && part.to && part.from > part.to) return failed("from is after to.");
      }
      const now = today();
      const stored = await withDatabase(tenant, async (query) => {
        const found: (DashboardPart | null)[] = [];
        // One after another: they share the transaction's one connection.
        for (const part of parts) found.push(await fromDatabase(query, tenant.orgId, part, now));
        return found;
      });
      if (!stored) return failed(UNAVAILABLE);

      const shown: DashboardPart[] = [];
      for (const [index, part] of parts.entries()) {
        const ready = stored[index] ?? (await fromElsewhere(tenant, workflow, part, now));
        if (!ready) return failed(UNAVAILABLE);
        shown.push(ready);
      }
      return {
        content: [text(`${title}. Amounts in PKR. Today is ${now}.`, ...shown.flatMap(lines))],
        structuredContent: { title, currency: "PKR" as const, parts: shown },
      };
    },
  );
}
