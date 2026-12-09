// The generate_sales_report Workflow: check, ask the owner to confirm a large
// range, read it month by month, add up, save, wait for an admin, publish. A finished step's result is saved and not run
// again, but a step that failed halfway is, so every write below is safe to repeat.
//
// A run lives for days, so it holds no authority: its params say who asked, and
// membership and role are read again inside each step that writes. The checks are
// inside the steps on purpose: a saved result must never stand for a right.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { NonRetryableError } from "cloudflare:workflows";
import { lapsed, planOf, type PlanName } from "../billing/plans";
import { errorCode, forTenant, type Query } from "../db";
import { isAdmin, membershipRole } from "../identity";
import { resolveJob, type Job } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import { compute, MAX_GROUPS, MONTH, type Group, type Month } from "./compute";
import {
  Approval,
  APPROVAL_DAYS,
  APPROVAL_EVENT,
  Confirmation,
  CONFIRM_ABOVE_MONTHS,
  CONFIRM_DAYS,
  CONFIRM_EVENT,
  monthAt,
  ReportParams,
} from "./shapes";

const RETRY: WorkflowStepConfig = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

export const PLAN_LAPSED = "The company's plan ended before this report finished, so it was stopped.";
export const STARTER_LEFT = "The person who started this report is no longer a member of the company.";
export const APPROVER_LEFT = "The approver is no longer a member of the company.";
export const APPROVER_DEMOTED = "The approver is no longer a company admin.";
export const EXPIRED = `Nobody approved it within ${APPROVAL_DAYS} days. Start a new report.`;

export const DECLINED = "The report was not confirmed, so it was not run.";
export const NOT_CONFIRMED = `Nobody confirmed it within ${CONFIRM_DAYS} day. Start a new report.`;

type Run = ReportParams & { reportId: string };

// Every change names the status it expects, so a retry or a second event cannot
// move a run that has already ended.
// No row back means the run was ended from outside (cancelled), so it stops.
const SET_STEP =
  "UPDATE reports SET current_step = $3 WHERE org_id = $1 AND report_id = $2 AND status = 'running' RETURNING 1";
const SAVE = `UPDATE reports SET status = 'awaiting_approval', current_step = 'waiting for approval', summary = $3,
    built_at = now()
  WHERE org_id = $1 AND report_id = $2 AND status = 'running' RETURNING 1`;
// $3 first day, $4 months.
const ASK = `UPDATE reports SET status = 'input_required', current_step = 'waiting for confirmation',
    order_count = (SELECT count(*) FROM orders
      WHERE org_id = $1 AND order_date >= $3::date AND order_date < $3::date + make_interval(months => $4))
  WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'input_required') RETURNING 1`;
const RESUME = `UPDATE reports SET status = 'running', current_step = 'confirmed'
  WHERE org_id = $1 AND report_id = $2 AND status IN ('input_required', 'running') RETURNING 1`;
const PUBLISH = `UPDATE reports SET status = 'published', current_step = 'published', approver_id = $3, published_at = now()
  WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'`;
// Ends a run without publishing. $3 status, $4 reason, $5 where it stopped.
const END = `UPDATE reports SET status = $3, reason = $4, current_step = $5, summary = NULL
  WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'input_required', 'awaiting_approval')`;

export class SalesReport extends WorkflowEntrypoint<Env, ReportParams> {
  /** One transaction for the run's company, with the starter's role read just before. */
  private async asStarter<T>(run: Run, work: (query: Query, job: Job) => Promise<T>): Promise<T> {
    const job = await resolveJob(this.env, run.envelope);
    // The plan is read now too: a cancellation stops the run at its next step.
    const { plan } = await planOf(job.orgId);
    return forTenant(
      job,
      async (query) => {
        const [started] = await query<{ plan: PlanName }>("SELECT plan FROM reports WHERE org_id = $1 AND report_id = $2", [
          job.orgId,
          run.reportId,
        ]);
        // Ends the run first, so the statements in `work`, which name the status they expect, change nothing.
        if (started && lapsed(started.plan, plan)) {
          await query(END, [job.orgId, run.reportId, "refused", PLAN_LAPSED, "check-plan"]);
        }
        return work(query, job);
      },
      "write",
    );
  }

  private end(run: Run, status: "refused" | "expired" | "failed" | "cancelled", reason: string, at: string) {
    return this.asStarter(run, async (query) => {
      await query(END, [run.envelope.orgId, run.reportId, status, reason, at]);
      return status;
    });
  }

  async run(event: Readonly<WorkflowEvent<ReportParams>>, step: WorkflowStep) {
    // Nothing outside step.do has an effect: this code runs again on every replay.
    const parsed = ReportParams.safeParse(event.payload);
    if (!parsed.success) throw new NonRetryableError("The run's params are not the expected shape");
    const run: Run = { ...parsed.data, reportId: event.instanceId };
    const { orgId, userId } = run.envelope;
    const key = [orgId, run.reportId];
    const where = JSON.stringify({ org: tenantKey(run.envelope), requestId: run.envelope.requestId, runId: run.reportId });
    let at = "check-starter";

    try {
      // The record must exist and be this person's, and they must still be in the company.
      const proceed = await step.do(at, RETRY, () =>
        this.asStarter(run, async (query, job) => {
          const [found] = await query(
            "SELECT 1 FROM reports WHERE org_id = $1 AND report_id = $2 AND user_id = $3 AND year = $4 AND status = 'running'",
            [...key, userId, run.year],
          );
          if (!found) return false;
          if (job.role === null) {
            await query(END, [...key, "refused", STARTER_LEFT, "check-starter"]);
            return false;
          }
          return true;
        }),
      );
      if (!proceed) return { outcome: "stopped" };

      // A large report waits for its owner. The task shows input_required, and
      // tasks/update sends the answer as an event.
      if (run.months > CONFIRM_ABOVE_MONTHS && !run.confirmed) {
        at = "ask-confirmation";
        const asked = await step.do(at, RETRY, () =>
          this.asStarter(run, async (query) => {
            const first = `${monthAt(run.year, run.startMonth, 0)}-01`;
            return (await query(ASK, [...key, first, run.months])).length > 0;
          }),
        );
        if (!asked) return { outcome: "stopped" };

        at = "wait-for-confirmation";
        let answer: unknown = null;
        try {
          const event = await step.waitForEvent<Confirmation>("confirmation", {
            type: CONFIRM_EVENT,
            timeout: `${CONFIRM_DAYS} day`,
          });
          answer = event.payload;
        } catch {
          // No answer in time: `answer` stays null.
        }

        at = "confirm";
        const resumed = await step.do(at, RETRY, () =>
          // The owner's membership is read now, however long the question waited.
          this.asStarter(run, async (query, job) => {
            const reply = Confirmation.safeParse(answer);
            const refusal =
              job.role === null
                ? STARTER_LEFT
                : answer === null
                  ? NOT_CONFIRMED
                  : !reply.success || reply.data.userId !== userId || !reply.data.confirmed
                    ? DECLINED
                    : null;
            if (refusal) {
              await query(END, [...key, "cancelled", refusal, "confirm"]);
              return false;
            }
            return (await query(RESUME, key)).length > 0;
          }),
        );
        if (!resumed) return { outcome: "cancelled" };
      }

      // One step for each month: a failure repeats only its month.
      const months: Month[] = [];
      for (let m = 1; m <= run.months; m++) {
        at = `read-month-${String(m).padStart(2, "0")}`;
        const name = at;
        months.push(
          await step.do(name, RETRY, async () => {
            const month = await this.asStarter(run, async (query): Promise<Month | null> => {
              if (!(await query(SET_STEP, [...key, name])).length) return null;
              const first = `${monthAt(run.year, run.startMonth, m - 1)}-01`;
              const [row] = await query<{ totals: (number | null)[]; products: Group[]; customers: Group[] }>(MONTH, [
                orgId,
                first,
                MAX_GROUPS + 1,
              ]);
              const [orders, units, paisa] = row!.totals;
              return { orders: orders ?? 0, units: units ?? 0, paisa: paisa ?? 0, products: row!.products, customers: row!.customers };
            });
            if (!month) throw new NonRetryableError("The run was stopped");
            if (month.products.length > MAX_GROUPS || month.customers.length > MAX_GROUPS) {
              throw new NonRetryableError("Too many products or customers for one report");
            }
            return month;
          }),
        );
      }

      at = "compute";
      const report = await step.do(at, async () => compute(run.year, months, run.startMonth));

      at = "save-report";
      const saved = await step.do(at, RETRY, () =>
        this.asStarter(run, async (query, job) => {
          if (job.role === null) {
            await query(END, [...key, "refused", STARTER_LEFT, "save-report"]);
            return false;
          }
          return (await query(SAVE, [...key, JSON.stringify(report)])).length > 0;
        }),
      );
      if (!saved) return { outcome: "refused" };

      // A waiting instance uses no CPU and no request: Cloudflare stores it and
      // wakes it when approve_report sends the event, or when the time is up.
      at = "wait-for-approval";
      let payload: unknown;
      try {
        const approval = await step.waitForEvent<Approval>("approval", {
          type: APPROVAL_EVENT,
          timeout: `${APPROVAL_DAYS} days`,
        });
        payload = approval.payload;
      } catch {
        at = "expire";
        await step.do(at, RETRY, () => this.end(run, "expired", EXPIRED, "expire"));
        return { outcome: "expired" };
      }

      at = "publish";
      const outcome = await step.do(at, RETRY, async () => {
        const approval = Approval.safeParse(payload);
        // Both people, read from D1 now, whatever was true when they acted.
        const approverRole = approval.success
          ? await membershipRole(this.env.DB, approval.data.approverId, orgId)
          : null;
        return this.asStarter(run, async (query, job) => {
          const refusal =
            job.role === null
              ? STARTER_LEFT
              : approverRole === null
                ? APPROVER_LEFT
                : !isAdmin(approverRole)
                  ? APPROVER_DEMOTED
                  : null;
          if (refusal || !approval.success) {
            await query(END, [...key, "refused", refusal ?? APPROVER_LEFT, "publish"]);
            return "refused";
          }
          await query(PUBLISH, [...key, approval.data.approverId]);
          return "published";
        });
      });
      console.log("report run:", where, outcome);
      return { outcome };
    } catch (error) {
      // The retries are used up. Record where, with no database detail.
      console.error("report run failed:", where, at, errorCode(error));
      const failedAt = at;
      await step.do("record-failure", RETRY, () =>
        this.end(run, "failed", `The step ${failedAt} kept failing. Start a new report.`, failedAt),
      );
      throw error;
    }
  }
}
