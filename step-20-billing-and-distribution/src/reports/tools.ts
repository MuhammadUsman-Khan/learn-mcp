// generate_sales_report answers with an MCP task when the client supports Tasks,
// and with a run ID when it does not. start_sales_report and get_report_status are
// the step 13 tools, kept as the fallback. Every read is under the caller's company.
import { chargeWork } from "../billing/meter";
import { UNITS_PER_REPORT_MONTH } from "../billing/plans";
import { span } from "../observe";
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult, McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { isAdmin } from "../identity";
import { failed, READ_ONLY, rowLines, text, UNAVAILABLE, withDatabase } from "../reply";
import type { Tenant } from "../tenant/context";
import { envelopeOf, tenantKey } from "../tenant/keys";
import { limited } from "../tenant/user-state";
import { SCREENS } from "../widgets";
import {
  APPROVAL_DAYS,
  APPROVAL_EVENT,
  CONFIRM_ABOVE_MONTHS,
  MAX_MONTHS,
  monthAt,
  Report,
  type Approval,
  type ReportParams,
} from "./shapes";
import { ConfirmationToken, needsConfirmation } from "../confirm";
import { takesTasks, taskOf } from "./tasks";

const SHOWN = 5;
const NOT_FOUND = "No report run with that ID was found. start_sales_report returns the run ID.";

const State = z.enum([
  "running",
  "input_required",
  "awaiting_approval",
  "published",
  "refused",
  "expired",
  "failed",
  "cancelled",
]);

const Started = z.object({ runId: z.string(), year: z.number() });
const Approved = z.object({ runId: z.string(), state: z.literal("approval_sent") });
const Status = z.object({
  runId: z.string(),
  year: z.number(),
  from: z.string().describe("First month, YYYY-MM"),
  to: z.string().describe("Last month, YYYY-MM"),
  state: State,
  finished: z.boolean().describe("True when nothing more will happen to this run"),
  currentStep: z.string(),
  reason: z.string().nullable(),
  publishedAt: z.string().nullable(),
  report: Report.extend({
    productCount: z.number(),
    customerCount: z.number(),
  })
    .nullable()
    .describe(`The saved report, with only the top ${SHOWN} products and customers`),
});

export type Found = {
  report_id: string;
  user_id: string;
  year: number;
  start_month: number;
  month_count: number;
  order_count: number | null;
  built: boolean;
  created_at: string;
  updated_at: string;
  status: z.infer<typeof State>;
  current_step: string;
  reason: string | null;
  published_at: string | null;
  summary: Report | null;
};

// The starter sees their own runs, and an admin every run of the company, to
// review before approving. Anyone else gets the same answer as for no run at all.
// $1 company, $2 caller, $3 is admin, $4 run ID or null for the latest.
const STAMP = `'YYYY-MM-DD"T"HH24:MI:SS"Z"'`;
const FIND = `SELECT report_id::text AS report_id, user_id, year, start_month, month_count, order_count,
    built_at IS NOT NULL AS built, status, current_step, reason, summary,
    to_char(created_at AT TIME ZONE 'UTC', ${STAMP}) AS created_at,
    to_char(updated_at AT TIME ZONE 'UTC', ${STAMP}) AS updated_at,
    to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
  FROM reports
  WHERE org_id = $1 AND (user_id = $2 OR $3::boolean) AND ($4::uuid IS NULL OR report_id = $4)
  ORDER BY created_at DESC LIMIT 1`;

export const find = (tenant: Tenant, runId: string | null) =>
  withDatabase(tenant, async (query) => ({
    row: (await query<Found>(FIND, [tenant.orgId, tenant.userId, isAdmin(tenant.role), runId]))[0] ?? null,
  }));

/**
 * The Workflow records its own failures. This covers one that could not, for
 * example because the database was what failed.
 */
export async function settled(workflow: Workflow<ReportParams>, row: Found): Promise<Found> {
  if (row.status !== "running") return row;
  const dead = await workflow
    .get(row.report_id)
    .then(async (instance) => ["errored", "terminated"].includes((await instance.status()).status))
    .catch(() => false);
  return dead ? { ...row, status: "failed", reason: "The run stopped with an error. Start a new report." } : row;
}

export const rangeOf = (row: Found) => ({
  from: monthAt(row.year, row.start_month, 0),
  to: monthAt(row.year, row.start_month, row.month_count - 1),
});

/** What get_report_status answers, and what a completed task holds. */
export function statusResult(row: Found) {
  const saved = row.status === "awaiting_approval" || row.status === "published" ? row.summary : null;
  const report = saved && {
    ...saved,
    products: saved.products.slice(0, SHOWN),
    customers: saved.customers.slice(0, SHOWN),
    productCount: saved.products.length,
    customerCount: saved.customers.length,
  };
  const status: z.infer<typeof Status> = {
    runId: row.report_id,
    year: row.year,
    ...rangeOf(row),
    state: row.status,
    finished: !["running", "input_required", "awaiting_approval"].includes(row.status),
    currentStep: row.current_step,
    reason: row.reason,
    publishedAt: row.published_at,
    report,
  };
  const lines = [`Report run ${status.runId} for ${status.from} to ${status.to}: ${row.status}. Step: ${row.current_step}.`];
  if (row.reason) lines.push(row.reason);
  if (row.status === "input_required") {
    lines.push(`It is large (${row.month_count} months, ${row.order_count} orders) and waits for its owner to confirm it.`);
  }
  if (row.status === "awaiting_approval") {
    lines.push(`Not published yet. A company admin must approve it within ${APPROVAL_DAYS} days of it being built.`);
  }
  if (report) {
    lines.push(
      `Amounts in PKR. ${report.totals.orders} orders, ${report.totals.units} units, revenue ${report.totals.revenue}.`,
      "By month:",
      ...rowLines(report.months),
      `Top products (of ${report.productCount}):`,
      ...rowLines(report.products),
      `Top customers (of ${report.customerCount}):`,
      ...rowLines(report.customers),
    );
  }
  return { content: [text(...lines)], structuredContent: status };
}

export function registerReportTools(server: McpServer, tenant: Tenant, workflow: Workflow<ReportParams>): void {
  /** Marks a run failed that has no working instance behind it. */
  const markFailed = (runId: string, reason: string) =>
    withDatabase(
      tenant,
      (query) =>
        query("UPDATE reports SET status = 'failed', reason = $3 WHERE org_id = $1 AND report_id = $2 AND status = 'running'", [
          tenant.orgId,
          runId,
          reason,
        ]),
      "write",
    );

  /** The record, then the Workflow. Returns the run ID, or why nothing started. */
  async function begin(params: Pick<ReportParams, "year" | "startMonth" | "months" | "confirmed">, plan: string) {
    const runId = crypto.randomUUID();
    // The record first, so the Workflow (and tasks/get) always finds it.
    const created = await withDatabase(
      tenant,
      (query) =>
        query(
          "INSERT INTO reports (org_id, report_id, user_id, year, start_month, month_count, plan) VALUES ($1, $2, $3, $4, $5, $6, $7)",
          [tenant.orgId, runId, tenant.userId, params.year, params.startMonth, params.months, plan],
        ),
      "write",
    );
    if (!created) return { error: `${UNAVAILABLE} Nothing was started.` };
    try {
      await span("workflow.create", { runId }, () =>
        workflow.create({ id: runId, params: { envelope: envelopeOf(tenant), ...params } }),
      );
    } catch (error) {
      console.error("workflow create failed:", tenantKey(tenant), (error as Error).name);
      await markFailed(runId, "The run could not be started.");
      return { error: "The report could not be started. Try again in a moment." };
    }
    return { runId };
  }

  const started = (runId: string, range: string, year: number) => ({
    content: [text(`Report run ${runId} for ${range} started. It is not ready yet.`, "Call get_report_status with this run ID.")],
    structuredContent: { runId, year },
  });

  const STARTS = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

  registerAppTool(
    server,
    "generate_sales_report",
    {
      title: "Generate a sales report",
      description: `Build the company's sales report for a range of months (up to ${MAX_MONTHS}): totals by month, product and customer. It runs in the background as a task, or returns a run ID to check with get_report_status. A range over ${CONFIRM_ABOVE_MONTHS} months needs the user's confirmation. A built report waits for a company admin to approve it before it is published. Each call starts a new run, so call it once.`,
      inputSchema: z.object({
        from: Month.describe("First month, YYYY-MM, such as 2025-07"),
        to: Month.describe("Last month, YYYY-MM, such as 2026-12"),
        confirm_large: z
          .boolean()
          .optional()
          .describe("Set true only after the user was told the size and said yes. Ignored when the client supports tasks."),
        confirmation_token: ConfirmationToken,
      }),
      // No outputSchema: the reply may be a task handle instead of a result.
      annotations: STARTS,
      _meta: { ui: { resourceUri: SCREENS.taskStatus.uri } },
    },
    // The SDK has no Tasks support. It passes the task result type through, and
    // the cast only tells TypeScript so.
    limited(tenant, async (input: { from: string; to: string; confirm_large?: boolean; confirmation_token?: string }, ctx: ServerContext) => {
      const { from, to, confirm_large, confirmation_token } = input;
      const [year, startMonth] = from.split("-").map(Number) as [number, number];
      const [endYear, endMonth] = to.split("-").map(Number) as [number, number];
      const months = (endYear - year) * 12 + endMonth - startMonth + 1;
      if (months < 1 || months > MAX_MONTHS) {
        return failed(`The range must be 1 to ${MAX_MONTHS} months, first month first. Nothing was started.`);
      }
      const now = new Date().toISOString().slice(0, 7);
      if (year < 2000 || from > now || endYear > Number(now.slice(0, 4))) {
        return failed("The range must start between 2000 and this month, and end no later than this year. Nothing was started.");
      }

      // A task can ask the user itself. Without one, the user is asked in the
      // chat and the model calls again (the two-call fallback).
      const large = months > CONFIRM_ABOVE_MONTHS;
      const asTask = takesTasks(ctx, large);
      if (large && !asTask && !confirm_large) {
        return failed(
          `This report covers ${months} months (${from} to ${to}), more than a year of orders. Nothing was started. Tell the user the size and, only if they say yes, call again with confirm_large true.`,
        );
      }
      const paid = await chargeWork(tenant, ctx, {
        tool: "generate_sales_report",
        args: { from, to },
        units: months * UNITS_PER_REPORT_MONTH,
        what: `This report covers ${months} months (${from} to ${to}).`,
        token: confirmation_token,
      });
      if ("reply" in paid) return paid.reply!;
      const run = await begin({ year, startMonth, months, confirmed: large && !asTask }, paid.plan);
      if ("error" in run) return failed(run.error!);
      if (!asTask) return started(run.runId, `${from} to ${to}`, year);
      const found = await find(tenant, run.runId);
      if (!found?.row) return failed(`${UNAVAILABLE} The report started with run ID ${run.runId}.`);
      return { resultType: "task", content: [], ...taskOf(found.row) } as CallToolResult;
    }),
  );

  registerAppTool(
    server,
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description:
        "Start building the company's sales report for one calendar year: totals by month, product and customer. It runs in the background and returns a run ID at once, before the report exists: check get_report_status. A finished report waits for a company admin to approve it before it is published. Each call starts a new run, so call it once. For a range of months, use generate_sales_report.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("The calendar year, such as 2026"),
        confirmation_token: ConfirmationToken,
      }),
      outputSchema: Started,
      annotations: STARTS,
      _meta: { ui: { resourceUri: SCREENS.taskStatus.uri } },
    },
    limited(tenant, async ({ year, confirmation_token }: { year: number; confirmation_token?: string }, ctx: ServerContext) => {
      if (year > new Date().getUTCFullYear()) return failed(`${year} has not started yet. Nothing was started.`);
      const paid = await chargeWork(tenant, ctx, {
        tool: "start_sales_report",
        args: { year },
        units: 12 * UNITS_PER_REPORT_MONTH,
        what: `This builds the report for the whole of ${year}.`,
        token: confirmation_token,
      });
      if ("reply" in paid) return paid.reply!;
      const run = await begin({ year, startMonth: 1, months: 12, confirmed: false }, paid.plan);
      return "error" in run ? failed(run.error!) : started(run.runId, String(year), year);
    }),
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report",
      description:
        "Show a report run's state, current step, any error and, once it is built, a short summary. Members see their own runs; admins see all of their company's. Without run_id it shows the latest one you can see. If it is still running, tell the user and check again after a few seconds or when they ask, not over and over. awaiting_approval means it is built but not published until an admin approves it.",
      inputSchema: z.object({
        run_id: z.union([z.uuid(), z.literal("")]).optional().describe("The run ID start_sales_report returned"),
      }),
      outputSchema: Status,
      annotations: READ_ONLY,
    },
    async ({ run_id }) => {
      const found = await find(tenant, run_id || null);
      if (!found) return failed(UNAVAILABLE);
      if (!found.row) return failed(NOT_FOUND);
      return statusResult(await settled(workflow, found.row));
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a sales report",
      description:
        "Approve a report that is awaiting_approval, so it is published. Company admins only. Publishing cannot be undone: show the user the figures from get_report_status first. The user must confirm. Only the user can decide to approve. It sends the approval and returns at once: check get_report_status to see whether it was published.",
      inputSchema: z.object({ run_id: z.uuid().describe("The run ID of the report"), confirmation_token: ConfirmationToken }),
      outputSchema: Approved,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    limited(tenant, async ({ run_id, confirmation_token }, extra: ServerContext) => {
      if (!isAdmin(tenant.role)) {
        return failed("403 Forbidden: only a company admin can approve a report. Ask your company admin. Nothing was approved.");
      }
      const found = await find(tenant, run_id);
      if (!found) return failed(`${UNAVAILABLE} Nothing was approved.`);
      if (!found.row) return failed(NOT_FOUND);
      if (found.row.status !== "awaiting_approval") {
        return failed(`This report is ${found.row.status}, not awaiting_approval. Nothing was approved.`);
      }
      const ask = await needsConfirmation(tenant, extra, {
        tool: "approve_report",
        args: { run_id },
        summary: `This publishes sales report ${run_id}. Publishing cannot be undone.`,
        word: "PUBLISH",
        token: confirmation_token,
      });
      if (ask) return ask;
      const approval: Approval = { approverId: tenant.userId };
      try {
        // The ID is used only after the record was found in the caller's company.
        await span("workflow.sendEvent", { runId: found.row.report_id, type: APPROVAL_EVENT }, async () => {
          const instance = await workflow.get(found.row.report_id);
          await instance.sendEvent({ type: APPROVAL_EVENT, payload: approval });
        });
      } catch (error) {
        console.error("approval send failed:", tenantKey(tenant), (error as Error).name);
        return failed("The approval could not be sent. Check get_report_status, then try again.");
      }
      return {
        content: [text(`Approval sent for report ${run_id}.`, "Call get_report_status to confirm it was published.")],
        structuredContent: { runId: run_id, state: "approval_sent" as const },
      };
    }),
  );
}
