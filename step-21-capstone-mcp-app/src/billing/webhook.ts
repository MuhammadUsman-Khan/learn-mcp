// POST /stripe/webhook: the only thing that changes a company's plan.
//
// The company is the one the server recorded for the Checkout session or
// subscription id. Metadata, client_reference_id and anything else in the event
// that names a company are never read.
import { env } from "cloudflare:workers";
import { z } from "zod";
import { errorCode, forTenant, type Query } from "../db";
import { billingContext, companyOfRef } from "../tenant/billing";
import { tenantKey } from "../tenant/keys";
import { PLAN_NAMES, type PlanName } from "./plans";
import { planOfPrice, verifySignature } from "./stripe";

const MAX_BYTES = 262_144;
const Id = z.string().min(1).max(255);

const Event = z.object({
  id: Id,
  type: z.string(),
  created: z.number().int(),
  livemode: z.boolean(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

const Session = z.object({ id: Id, subscription: Id.nullish(), customer: Id.nullish(), payment_status: z.string() });

const Subscription = z.object({
  id: Id,
  status: z.string(),
  items: z.object({ data: z.array(z.object({ price: z.object({ id: Id }) })) }).optional(),
});

const CHECKOUT = ["checkout.session.completed", "checkout.session.async_payment_succeeded"];
const SUBSCRIPTION = ["customer.subscription.updated", "customer.subscription.deleted"];
const ENDED = ["canceled", "unpaid", "incomplete_expired"];

type Change = { plan: PlanName; subscriptionId: string | null; customerId: string | null };

const reply = (status: number, outcome: string) => Response.json({ outcome }, { status });

/** One transaction for one company: the event is remembered and applied together, or not at all. */
function apply(orgId: string, event: z.infer<typeof Event>, change: (query: Query) => Promise<Change | null>) {
  return forTenant(
    billingContext(orgId),
    async (query) => {
      // Events for one company wait for each other.
      await query("SELECT pg_advisory_xact_lock(hashtext($1))", [`billing ${orgId}`]);
      const fresh = await query(
        `INSERT INTO stripe_events (event_id, org_id, type, created) VALUES ($1, $2, $3, to_timestamp($4))
         ON CONFLICT (event_id) DO NOTHING RETURNING 1`,
        [event.id, orgId, event.type, event.created],
      );
      if (!fresh.length) return "duplicate";
      const next = await change(query);
      if (!next) return "ignored";
      const [current] = await query<{ plan: PlanName; at: number }>(
        "SELECT plan, extract(epoch FROM changed_at)::float8 AS at FROM company_plans WHERE org_id = $1",
        [orgId],
      );
      // Stripe's times are whole seconds. In the same second the lower plan wins.
      const stale =
        current &&
        (event.created < current.at ||
          (event.created === current.at && PLAN_NAMES.indexOf(next.plan) > PLAN_NAMES.indexOf(current.plan)));
      if (stale) return "stale";
      await query(
        `INSERT INTO company_plans (org_id, plan, customer_id, subscription_id, changed_at)
         VALUES ($1, $2, $3, $4, to_timestamp($5))
         ON CONFLICT (org_id) DO UPDATE SET plan = excluded.plan, subscription_id = excluded.subscription_id,
           customer_id = coalesce(excluded.customer_id, company_plans.customer_id), changed_at = excluded.changed_at`,
        [orgId, next.plan, next.customerId, next.subscriptionId, event.created],
      );
      return "applied";
    },
    "write",
  );
}

/** A paid Checkout session: the plan is the one recorded when the session was made. */
const fromCheckout = (orgId: string, session: z.infer<typeof Session>) => async (query: Query) => {
  if (session.payment_status !== "paid" && session.payment_status !== "no_payment_required") return null;
  const [recorded] = await query<{ plan: PlanName; user_id: string }>(
    "SELECT plan, user_id FROM stripe_refs WHERE org_id = $1 AND ref = $2",
    [orgId, session.id],
  );
  if (!recorded) return null;
  if (session.subscription) {
    // So that later events about this subscription find the company.
    await query(
      "INSERT INTO stripe_refs (ref, org_id, user_id, plan) VALUES ($1, $2, $3, $4) ON CONFLICT (ref) DO NOTHING",
      [session.subscription, orgId, recorded.user_id, recorded.plan],
    );
  }
  return { plan: recorded.plan, subscriptionId: session.subscription ?? null, customerId: session.customer ?? null };
};

const fromSubscription = (orgId: string, type: string, subscription: z.infer<typeof Subscription>) => async (query: Query) => {
  const [current] = await query<{ subscription_id: string | null }>(
    "SELECT subscription_id FROM company_plans WHERE org_id = $1",
    [orgId],
  );
  // An old subscription ending must not take away the one the company has now.
  if (current?.subscription_id !== subscription.id) return null;
  if (type === "customer.subscription.deleted" || ENDED.includes(subscription.status)) {
    return { plan: "free" as const, subscriptionId: null, customerId: null };
  }
  if (subscription.status !== "active" && subscription.status !== "trialing") return null;
  const plan = planOfPrice(subscription.items?.data[0]?.price.id);
  return plan ? { plan, subscriptionId: subscription.id, customerId: null } : null;
};

export async function stripeWebhook(request: Request): Promise<Response> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret?.startsWith("whsec_")) return reply(503, "not configured");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) return reply(413, "too large");
  // The signature covers the exact bytes, so it is checked before any parsing.
  const body = await request.text();
  if (body.length > MAX_BYTES) return reply(413, "too large");
  if (!(await verifySignature(body, request.headers.get("stripe-signature"), secret))) return reply(400, "bad signature");

  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return reply(400, "not JSON");
  }
  const parsed = Event.safeParse(json);
  if (!parsed.success) return reply(400, "not an event");
  const event = parsed.data;
  if (event.livemode) return reply(400, "live mode is refused");

  const checkout = CHECKOUT.includes(event.type);
  if (!checkout && !SUBSCRIPTION.includes(event.type)) return reply(200, "ignored");
  const object = (checkout ? Session : Subscription).safeParse(event.data.object);
  if (!object.success) return reply(400, "unexpected object");

  try {
    const orgId = await companyOfRef(object.data.id);
    // A subscription can be announced before its Checkout session: Stripe sends it again.
    if (!orgId) return checkout ? reply(200, "unknown session") : reply(409, "unknown subscription, send again");
    const outcome = await apply(
      orgId,
      event,
      checkout
        ? fromCheckout(orgId, object.data as z.infer<typeof Session>)
        : fromSubscription(orgId, event.type, object.data as z.infer<typeof Subscription>),
    );
    console.log({ event: "stripe_webhook", org: tenantKey({ orgId }), type: event.type, outcome });
    return reply(200, outcome);
  } catch (error) {
    console.error("stripe webhook failed:", event.type, errorCode(error));
    // Not remembered, so Stripe's retry applies it.
    return reply(500, "try again");
  }
}
