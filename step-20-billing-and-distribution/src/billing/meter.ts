// The plan check on every tool call, and the extra charge for heavy work. The
// server decides, from the plan in Neon and the count in the company's object.
import type { ServerContext } from "@modelcontextprotocol/server";
import { needsConfirmation } from "../confirm";
import { failed, UNAVAILABLE } from "../reply";
import { usageOf } from "../tenant/billing";
import type { Tenant } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import { maySubscribe, nextPlan, paymentLink, sellsHere } from "./links";
import { LARGE_SHARE, monthOf, planOf, resetsOn, type Plan } from "./plans";

async function overLimit(tenant: Tenant, plan: Plan, used: number, units: number) {
  const next = nextPlan(plan.plan);
  const lines = [
    `Limit of ${plan.limit} units a month reached: your company has used ${used}, and this needs ${units}. Nothing was done.`,
    `The count starts again on ${resetsOn()} (UTC).`,
  ];
  if (sellsHere() && next) {
    const url = await paymentLink(tenant, plan, next);
    if (url) lines.push(`To upgrade, the user can open this page in their browser: ${url}`);
    else if (!maySubscribe(tenant.role)) lines.push("A company owner or admin can upgrade the plan.");
    else lines.push("Call upgrade_plan to upgrade.");
  }
  return failed(lines.join(" "));
}

const unchecked = (tenant: Tenant, error: unknown) => {
  console.error("plan check failed:", tenantKey(tenant), (error as Error).name);
  // Starts like a database failure, so the audit log counts it as an error.
  return failed(`${UNAVAILABLE} The plan could not be checked, so nothing was done.`);
};

export const shareOf = (units: number, plan: Plan) =>
  `It uses ${units} of your ${plan.limit} monthly units (${Math.ceil((units / plan.limit) * 100)}%).`;

/** Counts units against the company's month. Null if they fit, otherwise the reply to send. */
export async function charge(tenant: Tenant, units: number) {
  try {
    const plan = await planOf(tenant.orgId);
    const taken = await usageOf(tenant).take(monthOf(), units, plan.limit);
    return taken.ok ? null : await overLimit(tenant, plan, taken.used, units);
  } catch (error) {
    return unchecked(tenant, error);
  }
}

type Work = { tool: string; args: unknown; units: number; what: string; token: string | undefined };

/**
 * For work that costs more than a call. A large share of the month is confirmed
 * with the user first, and nothing is counted until they agree. Returns the plan
 * the work starts on, or the reply to send instead of starting.
 */
export async function chargeWork(tenant: Tenant, ctx: ServerContext, { tool, args, units, what, token }: Work) {
  try {
    const plan = await planOf(tenant.orgId);
    const used = await usageOf(tenant).used(monthOf());
    if (used + units > plan.limit) return { reply: await overLimit(tenant, plan, used, units) };
    if (units >= plan.limit * LARGE_SHARE) {
      const ask = await needsConfirmation(tenant, ctx, { tool, args, summary: `${what} ${shareOf(units, plan)}`, word: "RUN", token });
      if (ask) return { reply: ask };
    }
    const taken = await usageOf(tenant).take(monthOf(), units, plan.limit);
    if (!taken.ok) return { reply: await overLimit(tenant, plan, taken.used, units) };
    return { plan: plan.plan };
  } catch (error) {
    return { reply: unchecked(tenant, error) };
  }
}
