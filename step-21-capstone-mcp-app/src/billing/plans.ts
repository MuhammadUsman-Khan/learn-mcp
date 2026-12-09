// The company's plan and what work costs. The limits themselves are in Neon
// (the plans table), so a price change needs no deploy.
import { forTenant, type Query } from "../db";
import { billingContext } from "../tenant/billing";

/** Lowest first. */
export const PLAN_NAMES = ["free", "pro", "team"] as const;
export type PlanName = (typeof PLAN_NAMES)[number];

/** Every tool call costs one unit. These are on top, for work that costs more to run. */
export const UNITS_PER_REPORT_MONTH = 25;
export const UNITS_PER_IMPORT_ROW = 1;
/** Work that takes this share of the month's units or more is confirmed first. */
export const LARGE_SHARE = 0.25;

export type Plan = {
  plan: PlanName;
  title: string;
  limit: number;
  customerId: string | null;
  subscriptionId: string | null;
};

const CURRENT = `SELECT p.plan, p.title, p.monthly_units AS "limit", c.customer_id AS "customerId",
    c.subscription_id AS "subscriptionId"
  FROM plans p LEFT JOIN company_plans c ON c.org_id = $1
  WHERE p.plan = coalesce(c.plan, 'free')`;

export const readPlan = async (query: Query, orgId: string): Promise<Plan> => (await query<Plan>(CURRENT, [orgId]))[0]!;

/** Read afresh each time, so a cancellation acts on the very next check. */
export const planOf = (orgId: string) => forTenant(billingContext(orgId), (query) => readPlan(query, orgId));

/** True if the company no longer has the plan this work was started on. */
export const lapsed = (startedOn: PlanName, now: PlanName) => PLAN_NAMES.indexOf(now) < PLAN_NAMES.indexOf(startedOn);

/** Calendar months in UTC: "2026-12". */
export const monthOf = (at = new Date()) => at.toISOString().slice(0, 7);
export const resetsOn = (at = new Date()) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
