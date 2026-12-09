// The MCP Tasks extension (io.modelcontextprotocol/tasks) over the report
// Workflow. SDK v2 does not implement it, so the three methods are registered
// here as custom request handlers.
//
// A task ID is the report's ID, which is also its Workflow instance ID. Nothing
// is kept in memory: every answer is read from the report's row, so any copy of
// the Worker can give it. A task belongs to one person in one company, and to
// anyone else it does not exist.
import { span } from "../observe";
import { ProtocolError, ProtocolErrorCode, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { requireWriteScope } from "../scopes";
import { errorCode } from "../db";
import { UNAVAILABLE, withDatabase } from "../reply";
import type { Tenant } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import { CONFIRM_EVENT, type Confirmation, type ReportParams } from "./shapes";
import { find, rangeOf, settled, statusResult, type Found } from "./tools";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
/** The key of the one question a report task can ask. */
export const CONFIRM_KEY = "confirm-report-size";
export const CANCELLED_BY_USER = "You cancelled the report.";
const MISSING_CAPABILITY = -32021;
const POLL_MS = 3000;
const NOT_FOUND = "Task not found";

const CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
type Declared = { extensions?: Record<string, unknown>; elicitation?: { form?: unknown; url?: unknown } };

// Declared again on every request (protocol 2026-07-28). Older clients send no
// envelope, so they never get a task.
const declared = (ctx: ServerContext): Declared =>
  ((ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CAPABILITIES] as Declared | undefined) ?? {};

/** Whether to answer with a task. A task that will ask a question also needs a client that can show a form. */
export function takesTasks(ctx: ServerContext, willAsk: boolean): boolean {
  const { extensions, elicitation } = declared(ctx);
  if (!extensions?.[TASKS_EXTENSION]) return false;
  // An empty elicitation object means form mode.
  return !willAsk || Boolean(elicitation && (elicitation.form || !elicitation.url));
}

function progress(row: Found): string {
  const month = /^read-month-(\d+)$/.exec(row.current_step);
  return month ? `Reading month ${Number(month[1])} of ${row.month_count}` : `Step: ${row.current_step}`;
}

function status(row: Found) {
  // Built is final: a later refusal or expiry concerns publishing, and shows in
  // the result. A finished task never changes its status.
  if (row.built) return "completed" as const;
  if (row.status === "running") return "working" as const;
  if (row.status === "input_required") return "input_required" as const;
  return row.status === "failed" ? ("failed" as const) : ("cancelled" as const);
}

/** The Task fields shared by the handle and by tasks/get. */
export function taskOf(row: Found) {
  const state = status(row);
  const messages = {
    working: progress(row),
    completed: "The report is built.",
    input_required: "Waiting for you to confirm the size of the report.",
    failed: row.reason ?? "The report failed.",
    cancelled: row.reason ?? "The report was stopped.",
  };
  return {
    taskId: row.report_id,
    status: state,
    statusMessage: messages[state],
    createdAt: row.created_at,
    lastUpdatedAt: row.updated_at,
    ttlMs: null, // the record is kept in Neon
    pollIntervalMs: POLL_MS,
  };
}

function detailed(row: Found) {
  const task = taskOf(row);
  if (task.status === "completed") return { ...task, result: { ...statusResult(row), isError: false } };
  if (task.status === "failed") {
    return { ...task, error: { code: ProtocolErrorCode.InternalError, message: task.statusMessage } };
  }
  if (task.status !== "input_required") return task;
  const { from, to } = rangeOf(row);
  return {
    ...task,
    inputRequests: {
      [CONFIRM_KEY]: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: `This report covers ${row.month_count} months (${from} to ${to}) and ${row.order_count} orders, more than a year. Run it?`,
          requestedSchema: {
            type: "object",
            properties: { confirm: { type: "boolean", title: "Run this large report" } },
            required: ["confirm"],
          },
        },
      },
    },
  };
}

const TaskId = z.string().max(100);
const ById = z.looseObject({ taskId: TaskId });
const Answer = z.looseObject({ action: z.string(), content: z.record(z.string(), z.unknown()).optional() });
export function registerReportTasks(server: McpServer, tenant: Tenant, workflow: Workflow<ReportParams>): void {
  /** The caller's own task. Another company's, a colleague's and a made-up ID all look the same. */
  async function own(taskId: string, ctx: ServerContext): Promise<Found> {
    if (!declared(ctx).extensions?.[TASKS_EXTENSION]) {
      throw new ProtocolError(MISSING_CAPABILITY, "Missing required client capability", {
        requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
      });
    }
    if (!z.uuid().safeParse(taskId).success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_FOUND);
    const found = await find(tenant, taskId);
    if (!found) throw new ProtocolError(ProtocolErrorCode.InternalError, UNAVAILABLE);
    // Admins see colleagues' runs through get_report_status, not as tasks.
    if (!found.row || found.row.user_id !== tenant.userId) {
      throw new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_FOUND);
    }
    return found.row;
  }

  server.server.setRequestHandler("tasks/get", { params: ById }, async ({ taskId }, ctx) =>
    detailed(await settled(workflow, await own(taskId, ctx))),
  );

  server.server.setRequestHandler("tasks/update", { params: ById }, async ({ taskId }, ctx) => {
    requireWriteScope(ctx);
    const row = await own(taskId, ctx);
    // The SDK takes inputResponses out of the params and puts them on the context.
    const answer = Answer.safeParse(ctx.mcpReq.inputResponses?.[CONFIRM_KEY]).data;
    // Unknown keys, and answers to a question no longer open, are ignored.
    if (!answer || row.status !== "input_required") return {};
    // Who answered, not that they may: the Workflow reads membership again.
    const payload: Confirmation = {
      userId: tenant.userId,
      confirmed: answer.action === "accept" && answer.content?.confirm === true,
    };
    try {
      await span("workflow.sendEvent", { runId: row.report_id, type: CONFIRM_EVENT }, async () =>
        (await workflow.get(row.report_id)).sendEvent({ type: CONFIRM_EVENT, payload }),
      );
    } catch (error) {
      console.error("confirmation send failed:", tenantKey(tenant), (error as Error).name);
      throw new ProtocolError(ProtocolErrorCode.InternalError, "The answer could not be sent. Try again.");
    }
    return {};
  });

  server.server.setRequestHandler("tasks/cancel", { params: ById }, async ({ taskId }, ctx) => {
    requireWriteScope(ctx);
    const row = await own(taskId, ctx);
    // The row first: it is the record, and no step writes to a cancelled run.
    // A built report is a completed task, so there is nothing left to cancel.
    const cancelled = await withDatabase(
      tenant,
      async (query) => ({
        rows: await query(
          `UPDATE reports SET status = 'cancelled', reason = $4
           WHERE org_id = $1 AND report_id = $2 AND user_id = $3 AND built_at IS NULL
             AND status IN ('running', 'input_required') RETURNING 1`,
          [tenant.orgId, row.report_id, tenant.userId, CANCELLED_BY_USER],
        ),
      }),
      "write",
    );
    if (!cancelled) throw new ProtocolError(ProtocolErrorCode.InternalError, UNAVAILABLE);
    if (cancelled.rows.length) {
      try {
        await span("workflow.terminate", { runId: row.report_id }, async () =>
          (await workflow.get(row.report_id)).terminate(),
        );
      } catch (error) {
        // Already ended, or not reachable: its next step finds the row cancelled and stops.
        console.error("terminate failed:", tenantKey(tenant), errorCode(error));
      }
    }
    return {};
  });
}
