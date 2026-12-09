// Draft orders and the write limit, which live in one Durable Object per person
// per company. Each test uses its own person unless it says otherwise, because
// tests that share a person share an object.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { saveOrder, today } from "../src/orders";
import { openTenant, resolveTenant } from "../src/tenant/context";
import { userStateOf } from "../src/tenant/user-state";
import { seed, sql } from "./database";
import { Browser, callTool, mcpRequest, mockClientMetadata, rpc, type Tokens } from "./helpers";

let admin: Browser, owner: Browser;
let acme: string, beta: string;

beforeAll(async () => {
  mockClientMetadata();
  admin = await new Browser("draft-admin").signUp();
  owner = await new Browser("draft-owner").signUp();
  acme = await admin.createCompany("Acme");
  beta = await owner.createCompany("Beta");
  await seed("demo-karachi", acme);
  await seed("demo-karachi", beta);
});

async function member(name: string): Promise<{ who: Browser; tokens: Tokens }> {
  const who = await new Browser(name).signUp();
  await who.addTo(admin, acme);
  return { who, tokens: await who.connect(acme) };
}

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;
const rice = { customer: "Al-Noor Traders", product: "Basmati Rice 25 kg", quantity: 2 };
const sugar = { product: "white sugar 50 kg", quantity: 1 };
const view = async (who: Tokens) => (await call(who, "view_draft")).structuredContent;
const madeBy = async (userId: string) =>
  (await sql("SELECT count(*)::int AS n FROM orders WHERE created_by = $1", [userId]))[0]!.n as number;
const object = (orgId: string, userId: string) => userStateOf({ orgId, userId });

describe("a draft built over several calls", () => {
  it("collects lines, writes nothing until submitted, then records one order and empties", async () => {
    const { who, tokens } = await member("draft-rep");
    expect(await view(tokens)).toMatchObject({ state: "empty", items: [] });
    await call(tokens, "add_to_draft", rice);
    await call(tokens, "add_to_draft", sugar);
    // The same product again replaces its quantity, so a repeated call adds nothing.
    await call(tokens, "add_to_draft", { product: "Basmati Rice 25 kg", quantity: 5 });
    expect(await view(tokens)).toMatchObject({
      customer: "orders@alnoor.example",
      state: "open",
      items: [
        { product: "Basmati Rice 25 kg", quantity: 5 },
        { product: "White Sugar 50 kg", quantity: 1 },
      ],
    });
    expect(await madeBy(who.userId)).toBe(0);

    const saved = await call(tokens, "submit_draft");
    expect(saved.structuredContent.order.items).toHaveLength(2);
    expect(await madeBy(who.userId)).toBe(1);
    expect(await view(tokens)).toMatchObject({ state: "empty" });
    expect((await call(tokens, "submit_draft")).content[0].text).toContain("no draft");
    expect(await madeBy(who.userId)).toBe(1);
  });

  it("refuses what is wrong, keeping the draft as it was", async () => {
    const { tokens } = await member("draft-careful");
    const bad = async (args: Record<string, unknown>) => {
      const reply = await call(tokens, "add_to_draft", args);
      expect(reply.isError, JSON.stringify(args)).toBe(true);
      expect(reply.content[0].text).toContain("Nothing was added");
    };
    await bad(sugar); // no customer yet
    await bad({ ...rice, customer: "Nobody At All" });
    await bad({ ...rice, product: "No Such Thing" });
    expect(await view(tokens)).toMatchObject({ state: "empty" });
    await call(tokens, "add_to_draft", rice);
    const [other] = await sql("SELECT email FROM customers WHERE org_id = $1 AND name <> $2 LIMIT 1", [acme, rice.customer]);
    await bad({ ...sugar, customer: other!.email });
    expect((await view(tokens)).items).toHaveLength(1);
    await call(tokens, "clear_draft");
    expect(await view(tokens)).toMatchObject({ state: "empty" });
  });

  it("holds at most 20 products", async () => {
    const { who } = await member("draft-full");
    const state = object(acme, who.userId);
    for (let n = 1; n <= 20; n++) await state.add("c@example.com", { product: `P${n}`, quantity: 1 });
    expect(await state.add("c@example.com", { product: "P21", quantity: 1 })).toHaveProperty("refused");
    expect(await state.add("c@example.com", { product: "P1", quantity: 9 })).toHaveProperty("items");
  });
});

describe("submitting only once", () => {
  async function tenantFor(userId: string, orgId: string) {
    return openTenant(env, await resolveTenant(env, userId, orgId));
  }

  it("finds the order again when the reply was lost, and takes no edits meanwhile", async () => {
    const { who, tokens } = await member("draft-lost");
    await call(tokens, "add_to_draft", rice);
    // The order is saved, but the draft is never told.
    const draft = (await object(acme, who.userId).beginSubmit())!;
    const first = await saveOrder(
      await tenantFor(who.userId, acme),
      { customer: draft.customer, order_date: today(), items: draft.items },
      `draft:${who.userId}:${draft.id}`,
    );
    expect(first).toHaveProperty("order");
    expect(await view(tokens)).toMatchObject({ state: "submitting" });
    expect((await call(tokens, "add_to_draft", sugar)).content[0].text).toContain("being submitted");

    const retry = await call(tokens, "submit_draft");
    expect(retry.structuredContent.order).toEqual((first as { order: unknown }).order);
    expect(await madeBy(who.userId)).toBe(1);
    expect(await view(tokens)).toMatchObject({ state: "empty" });
  });

  it("records one order for two simultaneous submits", async () => {
    const { who, tokens } = await member("draft-twice");
    await call(tokens, "add_to_draft", rice);
    const replies = await Promise.all([call(tokens, "submit_draft"), call(tokens, "submit_draft")]);
    expect(replies.some((r) => !r.isError)).toBe(true);
    expect(await madeBy(who.userId)).toBe(1);
  });

  it("keeps the draft, editable, when the order is refused", async () => {
    const { who, tokens } = await member("draft-refused");
    await object(acme, who.userId).add("orders@alnoor.example", { product: "Withdrawn Item", quantity: 1 });
    const reply = await call(tokens, "submit_draft");
    expect(reply.content[0].text).toContain("Nothing was saved");
    expect(await view(tokens)).toMatchObject({ state: "open" });
    expect(await madeBy(who.userId)).toBe(0);
  });
});

describe("the write limit", () => {
  it("lets exactly 20 of 25 simultaneous calls through, then frees places as the minute passes", async () => {
    const { who } = await member("limit-exact");
    const state = object(acme, who.userId);
    const taken = await Promise.all(Array.from({ length: 25 }, () => state.take()));
    expect(taken.filter((t) => t.ok)).toHaveLength(20);
    await runInDurableObject(state, (_, ctx) => {
      ctx.storage.sql.exec("UPDATE hits SET at = at - 60000");
    });
    expect(await state.take()).toEqual({ ok: true });
  });

  it("holds for simultaneous tool calls", async () => {
    const { tokens } = await member("limit-tools");
    const replies = await Promise.all(Array.from({ length: 25 }, () => call(tokens, "clear_draft")));
    const refused = replies.filter((r) => r.isError);
    expect(refused).toHaveLength(5);
    expect(refused[0].content[0].text).toMatch(/Try again after \d{4}-.*retrying sooner will fail\. Nothing was saved\./);
  });

  it("stops every write tool and no read tool", async () => {
    const who = await new Browser("limit-all").signUp();
    await who.addTo(admin, acme, "admin");
    const tokens = await who.connect(acme);
    const state = object(acme, who.userId);
    await state.add("orders@alnoor.example", { product: "Basmati Rice 25 kg", quantity: 1 });
    for (let n = 0; n < 20; n++) await state.take();

    const writes: Record<string, Record<string, unknown>> = {
      add_policy_document: { name: "limit.md", text: "1. A rule." },
      add_to_draft: rice,
      approve_report: { run_id: "00000000-0000-4000-8000-000000000000" },
      start_sales_report: { year: 2026 },
      generate_sales_report: { from: "2026-01", to: "2026-12" },
      bulk_import_orders: { csv: "customer,order_date,product,quantity\nAl-Noor Traders,2026-01-05,White Sugar 50 kg,1" },
      clear_draft: {},
      create_order: { customer: rice.customer, items: [sugar] },
      invite_member: { email: "limit-new@example.com" },
      remove_member: { email: admin.email },
      submit_draft: {},
      upgrade_plan: { plan: "pro" },
      update_company_playbook: { monthly_revenue_target: 1, product_terms: [], signoff_steps: [] },
      update_company_settings: { sales_threshold: 1 },
    };
    // A new write tool without the limit, or without an entry here, fails.
    const tools = (await rpc(tokens, "tools/list")).result.tools;
    const writing = tools.filter((t: any) => !t.annotations.readOnlyHint).map((t: any) => t.name);
    expect(writing.sort()).toEqual(Object.keys(writes).sort());
    for (const [name, args] of Object.entries(writes)) {
      expect((await call(tokens, name, args)).content[0].text, name).toContain("Limit of 20 writes");
    }
    expect(await madeBy(who.userId)).toBe(0);
    expect(await view(tokens)).toMatchObject({ state: "open" });
    expect((await call(tokens, "list_orders")).isError).toBeFalsy();
  });
});

describe("the alarm", () => {
  it("clears a draft left untouched for a day, and only then", async () => {
    const { who, tokens } = await member("draft-stale");
    await call(tokens, "add_to_draft", rice);
    const state = object(acme, who.userId);
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await view(tokens)).toMatchObject({ state: "open" });
    await runInDurableObject(state, (_, ctx) => {
      ctx.storage.sql.exec("UPDATE draft SET touched_at = touched_at - ?", 24 * 60 * 60 * 1000);
    });
    expect(await runDurableObjectAlarm(state)).toBe(true);
    expect(await view(tokens)).toMatchObject({ state: "empty", items: [] });
    expect(await runDurableObjectAlarm(state)).toBe(false);
  });
});

describe("one object per person per company", () => {
  it("never shares a draft or a count between companies, even for the same user", async () => {
    const dan = await new Browser("draft-dan").signUp();
    await dan.addTo(admin, acme);
    await dan.addTo(owner, beta);
    const inAcme = await dan.connect(acme);
    const inBeta = await dan.connect(beta);
    expect(env.USER_STATE.idFromName(`org:${acme}:user:${dan.userId}`).toString()).not.toBe(
      env.USER_STATE.idFromName(`org:${beta}:user:${dan.userId}`).toString(),
    );

    await call(inAcme, "add_to_draft", rice);
    expect(await view(inBeta)).toMatchObject({ state: "empty" });
    expect((await call(inBeta, "submit_draft")).isError).toBe(true);
    await call(inBeta, "clear_draft");
    expect(await view(inAcme)).toMatchObject({ state: "open" });

    for (let n = 0; n < 20; n++) await object(acme, dan.userId).take();
    expect((await call(inAcme, "clear_draft")).isError).toBe(true);
    expect((await call(inBeta, "clear_draft")).isError).toBeFalsy();
  });

  it("gives a colleague no way in, whatever ids are slipped into the arguments", async () => {
    const one = await member("draft-one");
    const two = await member("draft-two");
    await call(one.tokens, "add_to_draft", rice);
    const slipped = { userId: one.who.userId, user_id: one.who.userId, orgId: acme, name: `org:${acme}:user:${one.who.userId}` };
    expect((await call(two.tokens, "view_draft", slipped)).structuredContent).toMatchObject({ state: "empty" });
    await call(two.tokens, "clear_draft", slipped);
    expect((await call(two.tokens, "submit_draft", slipped)).isError).toBe(true);
    expect(await view(one.tokens)).toMatchObject({ state: "open" });
  });

  it("lets a removed member submit nothing", async () => {
    const { who, tokens } = await member("draft-leaver");
    await call(tokens, "add_to_draft", rice);
    const removed = await admin.post("/api/auth/organization/remove-member", {
      organizationId: acme,
      memberIdOrEmail: who.email,
    });
    expect(removed.status).toBe(200);
    const reply = await mcpRequest(tokens.access_token, "tools/call", { name: "submit_draft", arguments: {} }, "submit_draft");
    expect(reply.status).toBe(401);
    expect(await madeBy(who.userId)).toBe(0);
  });
});
