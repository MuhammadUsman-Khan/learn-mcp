// Billing. Stripe is faked: calls to api.stripe.com are answered here, and
// webhook events are signed here with a made-up secret.
import { env } from "cloudflare:workers";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { monthOf } from "../src/billing/plans";
import { usageOf } from "../src/tenant/billing";
import { PlanView } from "../widgets/my-plan/view";
import { seed, setPlan, sql, urls, withClient } from "./database";
import { Browser, callOnce, CLIENT, REDIRECT, rpc, type Tokens } from "./helpers";

const sessions: { id: string; url: string; fields: URLSearchParams }[] = [];

function fakeOutside() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new Request(input).url;
    if (url === CLIENT) {
      return Response.json({
        client_id: CLIENT,
        client_name: "Claude",
        redirect_uris: [REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    if (url === "https://api.stripe.com/v1/checkout/sessions") {
      const id = `cs_test_${crypto.randomUUID()}`;
      const session = { id, url: `https://checkout.stripe.test/${id}`, fields: new URLSearchParams(String(init?.body)) };
      sessions.push(session);
      return Response.json({ id, url: session.url });
    }
    if (url === "https://api.stripe.com/v1/billing_portal/sessions") {
      return Response.json({ id: "bps_1", url: "https://billing.stripe.test/portal" });
    }
    throw new Error(`Unexpected outbound fetch: ${url}`);
  });
}

type Company = { admin: Browser; org: string; tokens: Tokens };

async function company(name: string, plan: "free" | "pro" | "team" = "free"): Promise<Company> {
  const admin = await new Browser(name).signUp();
  const org = await admin.createCompany(name);
  await setPlan(org, plan);
  await seed("hardware", org);
  return { admin, org, tokens: await admin.connect(org) };
}

beforeAll(fakeOutside);
const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callOnce(who, name, args)).result;
const planIn = async (org: string): Promise<string> =>
  (await sql("SELECT plan FROM company_plans WHERE org_id = $1", [org]))[0]?.plan ?? "free";
const used = (orgId: string) => usageOf({ orgId }).used(monthOf());
const fill = (orgId: string, units: number) => usageOf({ orgId }).take(monthOf(), units, 1_000_000);

const now = () => Math.floor(Date.now() / 1000);

async function signed(body: string, t = now(), secret = "whsec_made_up_for_tests") {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`));
  return `t=${t},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

const eventOf = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: `evt_${crypto.randomUUID()}`,
  type,
  created: now(),
  livemode: false,
  data: { object },
  ...extra,
});

async function deliver(event: unknown, signature?: string | null) {
  const body = JSON.stringify(event);
  const header = signature === undefined ? await signed(body) : signature;
  const response = await new Browser("stripe").call("/stripe/webhook", {
    method: "POST",
    headers: header === null ? {} : { "stripe-signature": header },
    body,
  });
  return { status: response.status, outcome: ((await response.json()) as { outcome: string }).outcome };
}

/** The company asks to upgrade; returns the session the server made for it. */
async function checkout(who: Company, plan: "pro" | "team" = "pro") {
  const reply = await call(who.tokens, "upgrade_plan", { plan });
  expect(reply.isError, reply.content[0].text).toBeFalsy();
  return sessions.at(-1)!;
}

const completed = (session: string, extra: Record<string, unknown> = {}, over: Record<string, unknown> = {}) =>
  eventOf(
    "checkout.session.completed",
    { id: session, subscription: `sub_${session}`, customer: "cus_1", payment_status: "paid", ...extra },
    over,
  );
const cancelled = (session: string, over: Record<string, unknown> = {}) =>
  eventOf("customer.subscription.deleted", { id: `sub_${session}`, status: "canceled" }, over);

/** Upgrades through the webhook; returns the session id. */
async function subscribe(who: Company, over: Record<string, unknown> = {}): Promise<string> {
  const { id } = await checkout(who);
  expect((await deliver(completed(id, {}, over))).outcome).toBe("applied");
  return id;
}

describe("who may pay, and how", () => {
  it("refuses a member who is not an owner or admin, and gives them no payment page", async () => {
    const acme = await company("bill-roles");
    const member = await new Browser("bill-member").signUp();
    await member.addTo(acme.admin, acme.org, "member");
    const tokens = await member.connect(acme.org);
    const before = sessions.length;

    const refused = await call(tokens, "upgrade_plan", { plan: "pro" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("only a company owner or admin");
    expect((await call(tokens, "get_my_plan")).structuredContent.upgrade.url).toBeNull();
    await fill(acme.org, 1000);
    const limit = await call(tokens, "list_stock");
    expect(limit.content[0].text).toContain("A company owner or admin can upgrade");
    expect(limit.content[0].text).not.toContain("https://");
    expect(sessions).toHaveLength(before);
  });

  it("sends an admin to Stripe's page, records the session for that company, and changes nothing yet", async () => {
    const acme = await company("bill-link");
    const reply = await call(acme.tokens, "upgrade_plan", { plan: "pro" });
    const session = sessions.at(-1)!;
    expect(reply.content[0].text).toContain(session.url);
    expect(session.fields.get("mode")).toBe("subscription");
    expect([...session.fields.keys()].filter((k) => k.includes("metadata") || k === "client_reference_id")).toEqual([]);
    expect(await sql("SELECT org_id, plan FROM stripe_refs WHERE ref = $1", [session.id])).toEqual([{ org_id: acme.org, plan: "pro" }]);
    expect(await planIn(acme.org)).toBe("free");
  });

  it("uses a URL-mode elicitation where the client has one, and never takes the answer as payment", async () => {
    const acme = await company("bill-url");
    const other = await company("bill-url-other");
    const params = { name: "upgrade_plan", arguments: { plan: "pro" } };
    const capabilities = { elicitation: { url: {} } };
    const asked = (await rpc(acme.tokens, "tools/call", params, "upgrade_plan", capabilities)).result;
    expect(asked.resultType).toBe("input_required");
    const request = Object.values(asked.inputRequests)[0] as any;
    expect(request.params).toMatchObject({ mode: "url", url: sessions.at(-1)!.url });
    expect(request.params.requestedSchema).toBeUndefined();

    const retry = { ...params, requestState: asked.requestState, inputResponses: { confirm: { action: "accept" } } };
    const theirs = (await rpc(other.tokens, "tools/call", retry, "upgrade_plan", capabilities)).result;
    expect(theirs.isError).toBe(true);
    const done = (await rpc(acme.tokens, "tools/call", retry, "upgrade_plan", capabilities)).result;
    expect(done.content[0].text).toContain("only when Stripe confirms");
    expect(await planIn(acme.org)).toBe("free");
  });
});

describe("the webhook", () => {
  it("refuses a missing, wrong or old signature, and a live-mode event", async () => {
    const acme = await company("bill-sign");
    const { id } = await checkout(acme);
    const event = completed(id);
    const body = JSON.stringify(event);
    for (const header of [null, "t=1,v1=00", await signed(body, now(), "whsec_wrong"), await signed(body, now() - 3600), await signed(`${body} `)]) {
      expect((await deliver(event, header)).status).toBe(400);
    }
    expect((await deliver(completed(id, {}, { livemode: true }))).status).toBe(400);
    expect(await planIn(acme.org)).toBe("free");
    expect(await sql("SELECT 1 FROM stripe_events WHERE org_id = $1", [acme.org])).toEqual([]);
  });

  it("changes only the company the session was recorded for, whatever the event says", async () => {
    const a = await company("bill-a");
    const b = await company("bill-b");
    const { id } = await checkout(a);
    const forged = completed(id, { client_reference_id: b.org, metadata: { orgId: b.org, org_id: b.org, plan: "team" } });
    expect((await deliver(forged)).outcome).toBe("applied");
    expect([await planIn(a.org), await planIn(b.org)]).toEqual(["pro", "free"]);
    // A session this server never made changes nobody.
    expect((await deliver(completed("cs_test_unknown", { metadata: { orgId: b.org } }))).outcome).toBe("unknown session");
    expect(await planIn(b.org)).toBe("free");
    expect((await call(b.tokens, "get_my_plan")).structuredContent).toMatchObject({ plan: "Free", limit: 1000 });
    expect((await call(a.tokens, "get_my_plan")).structuredContent).toMatchObject({ plan: "Pro", limit: 20000 });
  });

  it("applies an event delivered twice, or twice at once, only once", async () => {
    const acme = await company("bill-twice");
    const { id } = await checkout(acme);
    const event = completed(id);
    const outcomes = await Promise.all([deliver(event), deliver(event)]);
    expect(outcomes.map((o) => o.outcome).sort()).toEqual(["applied", "duplicate"]);
    expect((await deliver(event)).outcome).toBe("duplicate");
    expect(await sql("SELECT 1 FROM stripe_events WHERE org_id = $1", [acme.org])).toHaveLength(1);
  });

  it("does not let an older event undo a newer one", async () => {
    const acme = await company("bill-order");
    const { id } = await checkout(acme);
    // A cancellation that arrives before anything is known about the subscription is sent again.
    const gone = cancelled(id, { created: now() });
    expect((await deliver(gone)).status).toBe(409);
    expect((await deliver(completed(id, {}, { created: now() - 100 }))).outcome).toBe("applied");
    expect((await deliver(gone)).outcome).toBe("applied");
    expect(await planIn(acme.org)).toBe("free");
    const late = completed(id, {}, { created: now() - 50 });
    expect((await deliver(late)).outcome).toBe("stale");
    expect(await planIn(acme.org)).toBe("free");
  });

  it("ignores the end of a subscription the company has replaced", async () => {
    const acme = await company("bill-replaced");
    const first = await subscribe(acme, { created: now() - 100 });
    await sql("UPDATE company_plans SET subscription_id = 'sub_newer' WHERE org_id = $1", [acme.org]);
    expect((await deliver(cancelled(first))).outcome).toBe("ignored");
    expect(await planIn(acme.org)).toBe("pro");
  });

  it("lets the connector find only the one row whose id it holds", async () => {
    const a = await company("bill-rls-a");
    const b = await company("bill-rls-b");
    const mine = await checkout(a);
    await checkout(b);
    // npm run test:queries signs in as a superuser, which no policy binds.
    if (urls.TEST_BYPASS) return;
    await withClient(urls.TEST_APP_URL, async (client) => {
      expect((await client.query("SELECT * FROM stripe_refs")).rows).toEqual([]);
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.stripe_ref', $1, true)", [mine.id]);
      expect((await client.query("SELECT org_id FROM stripe_refs")).rows).toEqual([{ org_id: a.org }]);
      expect((await client.query("SELECT * FROM company_plans")).rows).toEqual([]);
      await client.query("ROLLBACK");
    });
  });
});

describe("limits", () => {
  it("never lets twenty calls at once pass the limit, and counts each company alone", async () => {
    const a = await company("bill-race-a");
    const b = await company("bill-race-b");
    await fill(a.org, 995);
    const replies = await Promise.all(Array.from({ length: 20 }, () => call(a.tokens, "list_stock", { limit: 1 })));
    expect(replies.filter((r) => !r.isError)).toHaveLength(5);
    for (const reply of replies.filter((r) => r.isError)) expect(reply.content[0].text).toContain("Limit of 1000 units");
    expect(await used(a.org)).toBe(1000);
    expect(await used(b.org)).toBe(0);
    expect((await call(b.tokens, "list_stock")).isError).toBeFalsy();
    expect(await used(b.org)).toBe(1);
  });

  it("says when it resets and where to upgrade, and still answers get_my_plan", async () => {
    const acme = await company("bill-full");
    await fill(acme.org, 1000);
    const refused = await call(acme.tokens, "list_stock");
    expect(refused.content[0].text).toMatch(/starts again on \d{4}-\d{2}-01.*https:\/\/checkout\.stripe\.test\//);
    const mine = await call(acme.tokens, "get_my_plan");
    expect(mine.structuredContent).toMatchObject({ used: 1000, left: 0, upgrade: { plan: "Pro", usdPerMonth: 29 } });
    // The same page is offered again, not a new session each time.
    expect(refused.content[0].text).toContain(mine.structuredContent.upgrade.url);
    // Upgrading takes effect on the next call.
    await subscribe(acme);
    expect((await call(acme.tokens, "list_stock")).isError).toBeFalsy();
  });

  it("keeps the limits and drops every offer when BILLING_LINKS is off", async () => {
    const acme = await company("bill-off");
    const vars = env as unknown as { BILLING_LINKS: string };
    vars.BILLING_LINKS = "off";
    try {
      const names = (await rpc(acme.tokens, "tools/list")).result.tools.map((t: any) => t.name);
      expect(names).toContain("get_my_plan");
      expect(names).not.toContain("upgrade_plan");
      await fill(acme.org, 1000);
      const refused = (await call(acme.tokens, "list_stock")).content[0].text;
      expect(refused).toContain("Limit of 1000 units");
      expect(refused).not.toMatch(/https|upgrade/i);
      expect((await call(acme.tokens, "get_my_plan")).structuredContent).toMatchObject({ plan: null, upgrade: null });
    } finally {
      vars.BILLING_LINKS = "on";
    }
  });

  it("draws a screen with a link and no way to type a payment", () => {
    const data = { plan: "Free", used: 10, limit: 1000, left: 990, resetsOn: "2027-01-01", upgrade: { plan: "Pro", units: 20000, usdPerMonth: 29, url: "https://x.test" } };
    const html = renderToStaticMarkup(createElement(PlanView, { data, open: () => {} }));
    expect(html).toContain("Upgrade on Stripe");
    expect(html).not.toMatch(/<(input|form|iframe)/);
  });
});
