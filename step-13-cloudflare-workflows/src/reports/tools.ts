// start_sales_report answers at once; the Workflow does the work. The status and
// approval tools read the run's record in Neon, under the caller's company.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { isAdmin } from "../identity";
import { failed, READ_ONLY, rowLines, text, UNAVAILABLE, withDatabase } from "../reply";
import type { Tenant } from "../tenant/context";
import { envelopeOf, tenantKey } from "../tenant/keys";
import { limited } from "../tenant/user-state";
import { APPROVAL_DAYS, APPROVAL_EVENT, Report, type Approval, type ReportParams } from "./shapes";

const SHOWN = 5;
const NOT_FOUND = "No report run with that ID was found. start_sales_report returns the run ID.";

const State = z.enum(["running", "awaiting_approval", "published", "refused", "expired", "failed"]);

const Started = z.object({ runId: z.string(), year: z.number() });
const Approved = z.object({ runId: z.string(), state: z.literal("approval_sent") });
const Status = z.object({
  runId: z.string(),
  year: z.number(),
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

type Found = {
  report_id: string;
  year: number;
  status: z.infer<typeof State>;
  current_step: string;
  reason: string | null;
  published_at: string | null;
  summary: Report | null;
};

// The starter sees their own runs, and an admin every run of the company, to
// review before approving. Anyone else gets the same answer as for no run at all.
// $1 company, $2 caller, $3 is admin, $4 run ID or null for the latest.
const FIND = `SELECT report_id::text AS report_id, year, status, current_step, reason, summary,
    to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
  FROM reports
  WHERE org_id = $1 AND (user_id = $2 OR $3::boolean) AND ($4::uuid IS NULL OR report_id = $4)
  ORDER BY created_at DESC LIMIT 1`;

const find = (tenant: Tenant, runId: string | null) =>
  withDatabase(tenant, async (query) => ({
    row: (await query<Found>(FIND, [tenant.orgId, tenant.userId, isAdmin(tenant.role), runId]))[0] ?? null,
  }));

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

  server.registerTool(
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description:
        "Start building the company's sales report for one calendar year: totals by month, product and customer. It runs in the background and returns a run ID at once, before the report exists: check get_report_status. A finished report waits for a company admin to approve it before it is published. Each call starts a new run, so call it once.",
      inputSchema: z.object({ year: z.number().int().min(2000).max(2100).describe("The calendar year, such as 2026") }),
      outputSchema: Started,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    limited(tenant, async ({ year }) => {
      if (year > new Date().getUTCFullYear()) return failed(`${year} has not started yet. Nothing was started.`);
      const runId = crypto.randomUUID();
      // The record first, so the Workflow always finds it.
      const created = await withDatabase(
        tenant,
        (query) =>
          query("INSERT INTO reports (org_id, report_id, user_id, year) VALUES ($1, $2, $3, $4)", [
            tenant.orgId,
            runId,
            tenant.userId,
            year,
          ]),
        "write",
      );
      if (!created) return failed(`${UNAVAILABLE} Nothing was started.`);
      try {
        await workflow.create({ id: runId, params: { envelope: envelopeOf(tenant), year } });
      } catch (error) {
        console.error("workflow create failed:", tenantKey(tenant), (error as Error).name);
        await markFailed(runId, "The run could not be started.");
        return failed("The report could not be started. Try again in a moment.");
      }
      return {
        content: [text(`Report run ${runId} for ${year} started. It is not ready yet.`, "Call get_report_status with this run ID.")],
        structuredContent: { runId, year },
      };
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
      let found = await find(tenant, run_id || null);
      if (!found) return failed(UNAVAILABLE);
      if (!found.row) return failed(NOT_FOUND);
      // The Workflow records its own failures. This covers one that could not,
      // for example because the database was what failed.
      if (found.row.status === "running") {
        const dead = await workflow
          .get(found.row.report_id)
          .then(async (instance) => ["errored", "terminated"].includes((await instance.status()).status))
          .catch(() => false);
        if (dead) {
          found = { row: { ...found.row, status: "failed", reason: "The run stopped with an error. Start a new report." } };
        }
      }
      const row = found.row!;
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
        state: row.status,
        finished: row.status !== "running" && row.status !== "awaiting_approval",
        currentStep: row.current_step,
        reason: row.reason,
        publishedAt: row.published_at,
        report,
      };
      const lines = [`Report run ${status.runId} for ${row.year}: ${row.status}. Step: ${row.current_step}.`];
      if (row.reason) lines.push(row.reason);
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
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve and publish a sales report",
      description:
        "Approve a report that is awaiting_approval, so it is published. Company admins only. Publishing cannot be undone: show the user the figures from get_report_status and ask them to confirm before calling. Only the user can decide to approve. It sends the approval and returns at once: check get_report_status to see whether it was published.",
      inputSchema: z.object({ run_id: z.uuid().describe("The run ID of the report") }),
      outputSchema: Approved,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    limited(tenant, async ({ run_id }) => {
      if (!isAdmin(tenant.role)) {
        return failed("403 Forbidden: only a company admin can approve a report. Ask your company admin. Nothing was approved.");
      }
      const found = await find(tenant, run_id);
      if (!found) return failed(`${UNAVAILABLE} Nothing was approved.`);
      if (!found.row) return failed(NOT_FOUND);
      if (found.row.status !== "awaiting_approval") {
        return failed(`This report is ${found.row.status}, not awaiting_approval. Nothing was approved.`);
      }
      const approval: Approval = { approverId: tenant.userId };
      try {
        // The ID is used only after the record was found in the caller's company.
        const instance = await workflow.get(found.row.report_id);
        await instance.sendEvent({ type: APPROVAL_EVENT, payload: approval });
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
