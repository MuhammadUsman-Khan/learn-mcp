// get_my_plan and upgrade_plan. Neither is counted against the limit, so a
// company that has run out can still see why and pay. Neither changes the plan:
// only Stripe's webhook does.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { WRITE_SCOPE } from "../auth";
import { payAtUrl } from "../confirm";
import { forTenant } from "../db";
import { failed, READ_ONLY, text, UNAVAILABLE } from "../reply";
import { MyPlan } from "../shapes";
import { billingContext, usageOf } from "../tenant/billing";
import type { Tenant } from "../tenant/context";
import { limited } from "../tenant/user-state";
import { SCREENS } from "../widgets";
import { maySubscribe, nextPlan, paymentLink, sellsHere } from "./links";
import { monthOf, planOf, resetsOn } from "./plans";

const priceList = (orgId: string) =>
  forTenant(billingContext(orgId), (query) =>
    query<{ plan: string; title: string; monthly_units: number; usd_per_month: number }>(
      "SELECT plan, title, monthly_units, usd_per_month FROM plans ORDER BY monthly_units",
    ),
  );

export function registerBillingTools(server: McpServer, tenant: Tenant): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "Show my company's plan and usage",
      description: sellsHere()
        ? "Show your company's plan, the units used and left this month, and when the count starts again. Use when the user asks about their plan, usage, limits or upgrading. It is not counted against the limit. It never changes the plan."
        : "Show how many units your company has used and has left this month, and when the count starts again. It is not counted against the limit.",
      inputSchema: z.object({}),
      outputSchema: MyPlan,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: SCREENS.myPlan.uri } },
    },
    async (_input: unknown, ctx: ServerContext) => {
      let view: MyPlan;
      try {
        const plan = await planOf(tenant.orgId);
        const used = await usageOf(tenant).used(monthOf());
        const next = sellsHere() ? nextPlan(plan.plan) : null;
        const offer = next && (await priceList(tenant.orgId)).find((p) => p.plan === next);
        // A token that may only read gets no payment page.
        const mayWrite = ctx.http?.authInfo?.scopes.includes(WRITE_SCOPE);
        const url = next && mayWrite ? await paymentLink(tenant, plan, next) : null;
        view = {
          plan: sellsHere() ? plan.title : null,
          used,
          limit: plan.limit,
          left: Math.max(0, plan.limit - used),
          resetsOn: resetsOn(),
          upgrade: offer ? { plan: offer.title, units: offer.monthly_units, usdPerMonth: offer.usd_per_month, url } : null,
        };
      } catch (error) {
        console.error("plan read failed:", (error as Error).name);
        return failed(UNAVAILABLE);
      }
      const lines = [
        `${view.plan ? `Plan: ${view.plan}. ` : ""}${view.used} of ${view.limit} units used this month, ${view.left} left. The count starts again on ${view.resetsOn} (UTC).`,
      ];
      if (view.upgrade) {
        const { plan, units, usdPerMonth, url } = view.upgrade;
        lines.push(`${plan} gives ${units} units a month for $${usdPerMonth}.`);
        if (url) lines.push(`Upgrade page (opens on Stripe, outside the chat): ${url}`);
        else if (!maySubscribe(tenant.role)) lines.push("A company owner or admin can upgrade.");
      }
      return { content: [text(...lines)], structuredContent: view };
    },
  );

  if (!sellsHere()) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade my company's plan",
      description:
        "Open Stripe's payment page so a company owner or admin can move to the pro or team plan. Payment happens on Stripe, never in the chat: never ask for card details. The plan changes only after Stripe confirms the payment, so check get_my_plan afterwards. A company that already pays is sent to Stripe's page for managing its subscription.",
      inputSchema: z.object({ plan: z.enum(["pro", "team"]).describe("The plan the user asked for") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    limited(tenant, async ({ plan }: { plan: "pro" | "team" }, ctx: ServerContext) => {
      if (!maySubscribe(tenant.role)) {
        return failed("403 Forbidden: only a company owner or admin can change the plan. Nothing was changed.");
      }
      let current;
      try {
        current = await planOf(tenant.orgId);
      } catch {
        return failed(`${UNAVAILABLE} Nothing was changed.`);
      }
      if (current.plan === plan) return failed(`Your company is already on the ${current.title} plan.`);
      return payAtUrl(tenant, ctx, {
        plan,
        message: current.subscriptionId ? "Change your subscription on Stripe." : `Pay for the ${plan} plan on Stripe (test mode).`,
        link: () => paymentLink(tenant, current, plan, false),
      });
    }),
  );
}
