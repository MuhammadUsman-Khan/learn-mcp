// Where the company can pay: always a page on Stripe, never anything in the chat
// or in a screen. Owners and admins only.
import { env } from "cloudflare:workers";
import { forTenant } from "../db";
import { isAdmin } from "../identity";
import { billingContext } from "../tenant/billing";
import type { Tenant } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import type { Plan } from "./plans";
import { configured, createCheckoutSession, createPortalSession } from "./stripe";

/** "off" for a ChatGPT directory listing: limits stay, and nothing sells or links to payment. */
export const sellsHere = () => (env.BILLING_LINKS as string) !== "off";

export const maySubscribe = (role: string) => isAdmin(role) || role.split(",").includes("owner");

export const nextPlan = (plan: Plan["plan"]) => (plan === "free" ? "pro" : plan === "pro" ? "team" : null);

// Stripe's sessions live for a day. A fresh one is reused for an hour.
const RECENT = `SELECT url FROM stripe_refs
  WHERE org_id = $1 AND plan = $2 AND url IS NOT NULL AND created_at > now() - interval '1 hour'
    -- Not one made before the last plan change: it may already be paid.
    AND created_at > coalesce((SELECT changed_at FROM company_plans WHERE org_id = $1), 'epoch')
  ORDER BY created_at DESC LIMIT 1`;

/**
 * A Stripe page for this company: Checkout for a company that does not pay yet,
 * otherwise the customer portal. The session is recorded against the company
 * before anyone sees its address. Null if it cannot be made.
 */
export async function paymentLink(tenant: Tenant, current: Plan, wanted: "pro" | "team", reuse = true): Promise<string | null> {
  if (!sellsHere() || !maySubscribe(tenant.role)) return null;
  try {
    if (current.subscriptionId) {
      return current.customerId ? (await createPortalSession(current.customerId)).url : null;
    }
    if (!configured(wanted)) return null;
    const billing = billingContext(tenant.orgId);
    if (reuse) {
      const [found] = await forTenant(billing, (query) => query<{ url: string }>(RECENT, [tenant.orgId, wanted]));
      if (found) return found.url;
    }
    const session = await createCheckoutSession(wanted);
    await forTenant(
      billing,
      (query) =>
        query("INSERT INTO stripe_refs (ref, org_id, user_id, plan, url) VALUES ($1, $2, $3, $4, $5)", [
          session.id,
          tenant.orgId,
          tenant.userId,
          wanted,
          session.url,
        ]),
      "write",
    );
    return session.url;
  } catch (error) {
    console.error("payment link failed:", tenantKey(tenant), (error as Error).name);
    return null;
  }
}
