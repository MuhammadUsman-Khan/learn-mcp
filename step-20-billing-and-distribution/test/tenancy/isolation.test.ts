// Act as one company and try to reach another's data. Every attempt must fail.
//
// Acme and Gamma share a database, so only the org_id filters and row-level
// security separate them. Beta is the enterprise company with its own database.
// The suite also runs with row-level security bypassed (npm run test:queries).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { SCREENS } from "../../src/widgets";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forTenant } from "../../src/db";
import { resolveTenant } from "../../src/tenant/context";
import { userStateOf } from "../../src/tenant/user-state";
import { connectionStringFor, placementOf } from "../../src/tenant/router";
import { place, seed, seedDedicated, sql, sqlDedicated, urls } from "../database";
import { Browser, callTool, claimsOf, mcpRequest, mockClientMetadata, rpc, type Tokens } from "../helpers";

let alice: Browser, mia: Browser, bela: Browser, gwen: Browser, dan: Browser;
let acme: string, beta: string, gamma: string;
let a: Tokens, miaT: Tokens, b: Tokens, g: Tokens, danAcme: Tokens, danBeta: Tokens;

// Words only one company has.
const BETA = /Zeta|zeta@/;
const GAMMA = /Omega|omega@/;

async function secrets(run: typeof sql, orgId: string, word: string) {
  await run("INSERT INTO customers (org_id, customer_id, email, name, city) VALUES ($1, 900001, $2, $3, 'Quetta')", [
    orgId,
    `${word.toLowerCase()}@hidden.example`,
    `${word} Hidden Stores`,
  ]);
  await run(
    `INSERT INTO products (org_id, product_id, category_id, name, list_price)
     SELECT $1, 900001, min(category_id), $2, 5 FROM categories WHERE org_id = $1`,
    [orgId, `${word} Secret Syrup`],
  );
}

beforeAll(async () => {
  mockClientMetadata();
  [alice, mia, bela, gwen, dan] = (await Promise.all(
    ["iso-alice", "iso-mia", "iso-bela", "iso-gwen", "iso-dan"].map((name) => new Browser(name).signUp()),
  )) as [Browser, Browser, Browser, Browser, Browser];
  acme = await alice.createCompany("Acme");
  beta = await bela.createCompany("Beta");
  gamma = await gwen.createCompany("Gamma");
  await mia.addTo(alice, acme);
  await dan.addTo(alice, acme);
  await dan.addTo(bela, beta);

  // The tier is set before the company has data, as the operator must.
  await place(beta, "HYPERDRIVE_ENT1");
  await seed("demo-karachi", acme);
  await seed("demo-karachi", gamma);
  await seedDedicated("demo-karachi", beta);
  await secrets(sqlDedicated, beta, "Zeta");
  await secrets(sql, gamma, "Omega");

  a = await alice.connect(acme);
  miaT = await mia.connect(acme);
  b = await bela.connect(beta);
  g = await gwen.connect(gamma);
  danAcme = await dan.connect(acme);
  danBeta = await dan.connect(beta);

  for (const [who, customer, product] of [
    [b, "zeta@hidden.example", "Zeta Secret Syrup"],
    [g, "omega@hidden.example", "Omega Secret Syrup"],
  ] as const) {
    const made = await callTool(who, "create_order", { customer, items: [{ product, quantity: 3 }] });
    expect(made.result.isError).toBeFalsy();
  }
  await callTool(b, "update_company_settings", { currency: "USD", sales_threshold: 111 });
  await callTool(g, "update_company_settings", { currency: "EUR", sales_threshold: 222 });
  for (const [who, word] of [
    [b, "Zeta"],
    [g, "Omega"],
  ] as const) {
    const made = await callTool(who, "add_policy_document", {
      name: "discounts.md",
      text: `1. ${word} and every discount rule is secret.`,
    });
    expect(made.result.structuredContent.saved).toBe(true);
  }
});

// This suite writes far more than a person does in a minute. The limit has its
// own tests in drafts.test.ts, so each test here starts with a fresh count.
beforeEach(async () => {
  for (const [who, orgId] of [
    [alice, acme],
    [bela, beta],
    [gwen, gamma],
  ] as const) {
    await runInDurableObject(userStateOf({ orgId, userId: who.userId }), (_, ctx) => {
      ctx.storage.sql.exec("DELETE FROM hits");
    });
  }
});

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;
const settings = async (who: Tokens) => (await call(who, "get_company_settings")).structuredContent;
const ordersIn = async (run: typeof sql, orgId: string) =>
  (await run("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [orgId]))[0].n as number;

describe("the tenant context and the router", () => {
  it("resolves company, user, role and tier from membership and the registry", async () => {
    expect(await resolveTenant(env, alice.userId, acme)).toMatchObject({
      orgId: acme,
      userId: alice.userId,
      role: "admin",
      tier: "shared",
      database: "HYPERDRIVE",
    });
    expect(await resolveTenant(env, dan.userId, beta)).toMatchObject({
      role: "member",
      tier: "enterprise",
      database: "HYPERDRIVE_ENT1",
    });
    expect(await resolveTenant(env, alice.userId, beta)).toBeNull();
  });

  it("keeps the enterprise company's rows in its own database only", async () => {
    expect(await ordersIn(sqlDedicated, beta)).toBeGreaterThan(0);
    expect(await ordersIn(sql, beta)).toBe(0);
    expect(await ordersIn(sqlDedicated, acme)).toBe(0);
    expect(await ordersIn(sqlDedicated, gamma)).toBe(0);
    expect(await sql("SELECT 1 FROM company_settings WHERE org_id = $1", [beta])).toEqual([]);
    expect(await sqlDedicated("SELECT currency FROM company_settings WHERE org_id = $1", [beta])).toEqual([
      { currency: "USD" },
    ]);
    // One person, two companies: each connection reaches its own database.
    expect(JSON.stringify(await call(danBeta, "list_orders", { limit: 25 }))).toMatch(BETA);
    expect(JSON.stringify(await call(danAcme, "list_orders", { limit: 25 }))).not.toMatch(BETA);
  });

  it("searches the dedicated company's passages in its own database only", async () => {
    const question = { question: "Zeta discount rule" };
    expect(JSON.stringify(await call(b, "search_sales_policy", question))).toMatch(BETA);
    expect(JSON.stringify(await call(a, "search_sales_policy", question))).not.toMatch(BETA);
    expect(await sql("SELECT 1 FROM policy_passages WHERE org_id = $1", [beta])).toEqual([]);
    expect(await sqlDedicated("SELECT 1 FROM policy_passages WHERE org_id = $1", [beta])).toHaveLength(1);
  });

  it("keeps a draft per company, and saves the dedicated company's in its own database", async () => {
    await call(danBeta, "add_to_draft", { customer: "zeta@hidden.example", product: "Zeta Secret Syrup", quantity: 1 });
    expect(JSON.stringify(await call(danAcme, "view_draft"))).not.toMatch(BETA);
    expect((await call(danAcme, "submit_draft")).isError).toBe(true);
    const saved = await call(danBeta, "submit_draft");
    expect(saved.structuredContent.order.customer_email).toBe("zeta@hidden.example");
    const bySource = "SELECT org_id FROM orders WHERE source_key LIKE $1";
    expect(await sqlDedicated(bySource, [`draft:${dan.userId}:%`])).toEqual([{ org_id: beta }]);
    expect(await sql(bySource, [`draft:${dan.userId}:%`])).toEqual([]);
  });

  it("never falls back to the shared database", async () => {
    expect(() => connectionStringFor(env, "HYPERDRIVE_ENT9")).toThrow();
    expect(() => connectionStringFor({ HYPERDRIVE: env.HYPERDRIVE } as Env, "HYPERDRIVE_ENT1")).toThrow();

    const zed = await new Browser("iso-zed").signUp();
    const org = (await zed.companies())[0]!.id;
    const tokens = await zed.connect();
    await sql("INSERT INTO tenants (org_id, tier, db_binding) VALUES ($1, 'enterprise', 'HYPERDRIVE_ENT9')", [org]);
    await expect(placementOf(env, org)).rejects.toThrow();
    expect((await mcpRequest(tokens.access_token, "tools/list")).status).toBe(503);
    await sql("DELETE FROM tenants WHERE org_id = $1", [org]);
  });

  it("gives a dedicated database to one company, and moves no company that has data", async () => {
    const other = (await (await new Browser("iso-other").signUp()).companies())[0]!.id;
    await expect(place(other, "HYPERDRIVE_ENT1")).rejects.toThrow(/duplicate key/);
    await expect(place(acme, "HYPERDRIVE_ENT1")).rejects.toThrow(/already has data/);
  });

  it("has the same schema in both databases", async () => {
    for (const query of [
      "SELECT name FROM schema_migrations ORDER BY name",
      `SELECT table_schema, table_name, column_name, data_type FROM information_schema.columns
       WHERE table_schema IN ('public', 'staging') ORDER BY 1, 2, 3`,
      "SELECT schemaname, tablename, policyname, qual, with_check FROM pg_policies ORDER BY 1, 2, 3",
    ]) {
      const shared = await sql(query);
      expect(shared.length).toBeGreaterThan(0);
      expect(await sqlDedicated(query)).toEqual(shared);
    }
  });
});

describe("every tool, resource and prompt, as Acme", () => {
  // One entry per tool, asked as widely as it can be. A new tool without one fails.
  const calls: Record<string, Record<string, unknown>[]> = {
    list_orders: [{ limit: 25 }],
    get_sales_summary: ["month", "product", "customer"].map((group_by) => ({ group_by, limit: 50 })),
    answer_business_question: ["best_customers", "top_products", "revenue_by_city"].map((question) => ({
      question,
      limit: 50,
    })),
    compare_designs: ["total_revenue", "customer_cities", "product_sales"].map((question) => ({ question })),
    describe_schema: [{}],
    create_order: [{ customer: "Al-Noor Traders", items: [{ product: "Basmati Rice 25 kg", quantity: 1 }] }],
    list_my_companies: [{}],
    open_order_form: [{}],
    list_order_options: [{ kind: "customer" }, { kind: "product" }],
    search_sales_policy: [{ question: "Zeta and Omega discount rules" }],
    find_products: [{ description: "Zeta or Omega secret syrup" }],
    add_policy_document: [{ name: "acme-notes.md", text: "1. Acme closes on Sunday." }],
    add_to_draft: [
      { customer: "Al-Noor Traders", product: "Basmati Rice 25 kg", quantity: 1 },
      { customer: "omega@hidden.example", product: "Omega Secret Syrup", quantity: 1 },
    ],
    view_draft: [{}],
    submit_draft: [{}],
    clear_draft: [{}],
    get_company_settings: [{}],
    get_my_plan: [{}],
    upgrade_plan: [{ plan: "pro" }],
    update_company_settings: [{ fiscal_year_start_month: 7 }],
    list_company_members: [{}],
    get_company_playbook: [{}],
    update_company_playbook: [{ monthly_revenue_target: 1000, product_terms: [], signoff_steps: ["Acme manager"] }],
    invite_member: [{ email: "iso-new@example.com" }],
    remove_member: [{ email: "iso-gwen@example.com" }],
    // A row naming another company's customer fails as "not found" in Acme.
    bulk_import_orders: [
      { csv: ["customer,order_date,product,quantity", "omega@hidden.example,2026-01-05,Omega Secret Syrup,1"].join(String.fromCharCode(10)) },
    ],
    get_import_status: [{}],
    start_sales_report: [{ year: 2026 }],
    generate_sales_report: [{ from: "2026-01", to: "2026-12" }],
    get_report_status: [{}],
    list_recent_events: [{}, { name: "order.created", limit: 25 }, { name: "sales.threshold_reached", limit: 25 }],
    // Strict: the slipped ids are refused outright. matrix and dashboard tests read its data.
    show_dashboard: [{ parts: [{ type: "kpi" }, { type: "table" }, { type: "draft" }] }],
    approve_report: [{ run_id: "00000000-0000-4000-8000-000000000000" }],
  };

  it("shows nothing of Beta or Gamma, even with their ids slipped into the arguments", async () => {
    const tools = (await rpc(a, "tools/list")).result.tools;
    expect(Object.keys(calls).sort()).toEqual(tools.map((t: any) => t.name).sort());
    for (const [name, variants] of Object.entries(calls)) {
      for (const args of variants) {
        for (const victim of [beta, gamma]) {
          const slipped = { org_id: victim, orgId: victim, organizationId: victim, user_id: bela.userId };
          const reply = JSON.stringify(await call(a, name, { ...args, ...slipped }));
          expect(reply, name).not.toMatch(BETA);
          expect(reply, name).not.toMatch(GAMMA);
          expect(reply, name).not.toContain(victim);
          expect(reply, name).not.toContain(bela.email);
        }
      }
    }
    // The writes among them landed in Acme only.
    expect(await settings(b)).toMatchObject({ currency: "USD", fiscalYearStartMonth: 1 });
    expect(await settings(g)).toMatchObject({ currency: "EUR", fiscalYearStartMonth: 1 });
    expect(await ordersIn(sql, gamma)).toBeGreaterThan(0);
  });

  it("takes no company or user id in any input schema", async () => {
    for (const tool of (await rpc(a, "tools/list")).result.tools) {
      for (const input of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(input, tool.name).not.toMatch(/org|company|user|tenant|member_?id|database|binding/i);
      }
    }
  });

  it("gets nothing from a guessed order position, number or id", async () => {
    for (const [run, orgId] of [
      [sqlDedicated, beta],
      [sql, gamma],
    ] as const) {
      const [theirs] = await run(
        `SELECT order_id::text AS id, (order_date + 1)::text AS date FROM orders
         WHERE org_id = $1 ORDER BY order_id DESC LIMIT 1`,
        [orgId],
      );
      // A cursor is only a sort position: it is read inside the caller's company.
      const cursor = btoa(JSON.stringify([theirs.date, "999999999999"]));
      const page = JSON.stringify(await call(a, "list_orders", { limit: 25, cursor }));
      expect(page).not.toMatch(BETA);
      expect(page).not.toMatch(GAMMA);
    }
    for (const [theirs, madeUp] of [
      [{ customer: "zeta@hidden.example" }, { customer: "no-one@nowhere.example" }],
      [{ customer: "Omega Hidden Stores" }, { customer: "No Such Customer" }],
      [{ product: "Zeta Secret Syrup" }, { product: "No Such Product" }],
      [{ product: "Omega Secret Syrup" }, { product: "No Such Product" }],
    ]) {
      expect(await call(a, "list_orders", theirs)).toEqual(await call(a, "list_orders", madeUp));
    }
  });

  it("has only the static screens as resources, and no prompts to ask", async () => {
    // The screens are the same for everyone and hold no company data.
    const { resources } = (await rpc(a, "resources/list")).result;
    expect(resources.map((r: any) => r.uri).sort()).toEqual(Object.values(SCREENS).map((s) => s.uri).sort());
    // One template, for the skill files (test/skills.test.ts covers what it serves).
    const { resourceTemplates } = (await rpc(a, "resources/templates/list")).result;
    expect(resourceTemplates.map((t: any) => t.uriTemplate)).toEqual(["skill://{+path}"]);
    for (const { uri } of Object.values(SCREENS)) {
      const page = JSON.stringify(await rpc(a, "resources/read", { uri }, uri));
      for (const org of [acme, beta, gamma]) expect(page).not.toContain(org);
      expect(page).not.toMatch(BETA);
      expect(page).not.toMatch(GAMMA);
    }
    for (const [method, params, name] of [
      ["resources/read", { uri: `orders://${gamma}/1` }, `orders://${gamma}/1`],
      ["prompts/list", {}, undefined],
      ["prompts/get", { name: "orders" }, "orders"],
    ] as const) {
      const reply = await rpc(a, method, params, name);
      expect(reply.error, method).toBeDefined();
      expect(JSON.stringify(reply.result ?? null)).not.toMatch(GAMMA);
    }
  });
});

describe("company playbooks across the two tiers", () => {
  it("keeps the dedicated company's playbook in its own database, and from the others", async () => {
    const uri = "skill://company-playbook/SKILL.md";
    const playbook = async (who: Tokens) => (await rpc(who, "resources/read", { uri }, uri)).result.contents[0].text;
    await call(b, "update_company_playbook", {
      monthly_revenue_target: 77,
      product_terms: [],
      signoff_steps: ["Bramble sign-off"],
    });
    const stored = "SELECT 1 FROM company_playbook WHERE org_id = $1";
    expect(await sql(stored, [beta])).toEqual([]);
    expect(await sqlDedicated(stored, [beta])).toHaveLength(1);
    expect(await playbook(b)).toContain("Bramble sign-off");
    for (const who of [a, g]) expect(await playbook(who)).not.toContain("Bramble");
  });
});

describe("KV keys", () => {
  it("caches each company's settings under that company's key", async () => {
    for (const [who, currency] of [
      [b, "USD"],
      [g, "EUR"],
      [a, "PKR"],
    ] as const) {
      expect((await settings(who)).currency).toBe(currency);
    }
    const keys = (await env.CONFIG.list()).keys.map((k) => k.name);
    for (const org of [acme, beta, gamma]) expect(keys).toContain(`org:${org}:settings`);
    for (const key of keys) expect(key).toMatch(/^org:[A-Za-z0-9_-]+:settings$/);
  });

  it("reads only its own key, whatever the others hold", async () => {
    const poison = JSON.stringify({ currency: "XXX", fiscalYearStartMonth: 2, salesThreshold: 9 });
    for (const key of ["settings", `org:${gamma}:settings`, `org:${beta}:settings`]) await env.CONFIG.put(key, poison);
    await env.CONFIG.delete(`org:${acme}:settings`);
    expect((await settings(a)).currency).toBe("PKR");
    // Gamma's own key is what Gamma is served: the cache really is in use.
    expect((await settings(g)).currency).toBe("XXX");
    await env.CONFIG.delete(`org:${gamma}:settings`);
    await env.CONFIG.delete(`org:${beta}:settings`);
  });

  it("clears the company's copy on update, and ignores a broken one", async () => {
    await settings(a);
    await call(a, "update_company_settings", { sales_threshold: 5000.5 });
    expect(await settings(a)).toMatchObject({ salesThreshold: 5000.5, fiscalYearStartMonth: 7 });
    await env.CONFIG.put(`org:${acme}:settings`, "not json");
    expect((await settings(a)).salesThreshold).toBe(5000.5);
  });
});

// Skipped in the bypass run, which switches this protection off on purpose.
describe.skipIf(urls.TEST_BYPASS)("a query with its WHERE clause removed", () => {
  const as = (database: "HYPERDRIVE" | "HYPERDRIVE_ENT1", orgId: string, text: string) =>
    forTenant({ connectionString: connectionStringFor(env, database), orgId }, (query) => query(text));

  it.each(["customers", "products", "orders", "order_items", "company_settings", "company_playbook", "tenants", "event_outbox"])(
    "%s: shows Acme no other company's row",
    async (table) => {
      for (const database of ["HYPERDRIVE", "HYPERDRIVE_ENT1"] as const) {
        const rows = await as(database, acme, `SELECT DISTINCT org_id FROM ${table}`);
        for (const row of rows) expect(row.org_id).toBe(acme);
      }
    },
  );

  it("lets the connector change no company's tier", async () => {
    for (const text of ["UPDATE tenants SET tier = 'shared'", "DELETE FROM tenants", "DELETE FROM company_settings", "DELETE FROM company_playbook"]) {
      await expect(
        forTenant({ connectionString: env.HYPERDRIVE.connectionString, orgId: beta }, (q) => q(text), "write"),
      ).rejects.toThrow(/permission denied/);
    }
  });
});

describe("a company you do not belong to", () => {
  it("cannot be chosen when connecting, nor written into a token", async () => {
    for (const org of [beta, gamma]) {
      expect((await alice.post("/api/auth/organization/set-active", { organizationId: org })).status).toBe(403);
    }
    const [header, , signature] = a.access_token.split(".");
    const payload = btoa(JSON.stringify({ ...claimsOf(a.access_token), org_id: beta }))
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    expect((await mcpRequest(`${header}.${payload}.${signature}`, "tools/list")).status).toBe(401);
  });

  it("is closed on the next call after removal, in both tiers", async () => {
    for (const [admin, tokens] of [
      [a, danAcme],
      [b, danBeta],
    ] as const) {
      expect((await call(tokens, "list_orders", { limit: 1 })).isError).toBeFalsy();
      const removed = await call(admin, "remove_member", { email: dan.email });
      expect(removed.structuredContent.removed).toBe(true);
      expect((await mcpRequest(tokens.access_token, "tools/list")).status).toBe(401);
      expect((await dan.refresh(tokens)).status).toBe(400);
    }
  });

  it("refuses a demoted admin the admin tools on the next call", async () => {
    const eva = await new Browser("iso-eva").signUp();
    await eva.addTo(bela, beta, "admin");
    const tokens = await eva.connect(beta);
    expect((await call(tokens, "update_company_settings", { sales_threshold: 333 })).isError).toBeFalsy();
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?").bind(eva.userId).run();
    for (const [name, args] of [
      ["update_company_settings", { sales_threshold: 444 }],
      ["invite_member", { email: "x@example.com", role: "admin" }],
      ["remove_member", { email: bela.email }],
      ["list_company_members", {}],
    ] as const) {
      const reply = await call(tokens, name, args);
      expect(reply.isError, name).toBe(true);
      expect(reply.content[0].text).toContain("403");
    }
    expect((await settings(b)).salesThreshold).toBe(333);
    expect((await call(miaT, "update_company_settings", { currency: "USD" })).content[0].text).toContain("403");
  });
});

describe("a bulk import for the company with its own database", () => {
  it("writes there only, and no other company can see its status", async () => {
    const csv = ["customer,order_date,product,quantity", "zeta@hidden.example,2026-01-05,Zeta Secret Syrup,2"].join("\n");
    const started = (await callTool(b, "bulk_import_orders", { csv })).result.structuredContent;
    const key = [`import:${started.importId}:1`];
    const find = "SELECT org_id FROM orders WHERE source_key = $1";
    // The local queue delivers it.
    await vi.waitFor(async () => expect(await sqlDedicated(find, key)).toEqual([{ org_id: beta }]), {
      timeout: 30_000,
      interval: 1000,
    });
    expect(await sql(find, key)).toEqual([]);
    for (const other of [a, g]) {
      const reply = await callTool(other, "get_import_status", { import_id: started.importId });
      expect(reply.result.content[0].text).toContain("No import of yours");
    }
  });
});

describe("a sales report for the company with its own database", () => {
  it("is saved there only, and no other company can see or approve it", async () => {
    const { runId } = (await callTool(b, "start_sales_report", { year: 2026 })).result.structuredContent;
    const find = "SELECT org_id, status FROM reports WHERE report_id = $1";
    await vi.waitFor(
      async () => expect(await sqlDedicated(find, [runId])).toEqual([{ org_id: beta, status: "awaiting_approval" }]),
      { timeout: 30_000, interval: 500 },
    );
    expect(await sql(find, [runId])).toEqual([]);
    // Acme's and Gamma's admins hold a real run ID of Beta's.
    for (const other of [a, g]) {
      for (const name of ["get_report_status", "approve_report"]) {
        const reply = await callTool(other, name, { run_id: runId });
        expect(reply.result.content[0].text, name).toContain("No report run");
      }
    }
    expect(await sqlDedicated(find, [runId])).toEqual([{ org_id: beta, status: "awaiting_approval" }]);
    // Beta's own admin can, and the Workflow publishes in the same database.
    expect((await callTool(b, "approve_report", { run_id: runId })).result.isError).toBeFalsy();
    await vi.waitFor(async () => expect((await sqlDedicated(find, [runId]))[0].status).toBe("published"), {
      timeout: 30_000,
      interval: 500,
    });
  });
});
