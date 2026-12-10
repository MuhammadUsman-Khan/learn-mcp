// Act as one company and try to reach another's data. Every attempt must fail.
//
// Acme (hardware) and Gamma (grocery) share one database, so only the org_id
// filters in the queries and row-level security keep them apart. The suite also
// runs with row-level security bypassed (npm run test:queries): then the filters
// alone must hold.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import { tenantKey, tenantObjectName } from "../../src/tenant/keys";
import { urls, withClient, sql } from "../database";
import { addStaff, call, makeCompany, once, rpc, type Company } from "../helpers";
import type { Tokens } from "../helpers";

let acme: Company, gamma: Company;
let acmeStaff: Tokens;

// Words only one company has.
const GAMMA_WORDS = /GR-1\d\d|Karachi|Sindh|Basmati|Dairy/;
const ACME_WORDS = /HW-\d\d\d|Lahore|Punjab|Indus Paints|hammer/i;

const everything = async (who: Tokens): Promise<string> => {
  const parts = await Promise.all([
    call(who, "list_stock", { limit: 50 }),
    call(who, "list_suppliers"),
    call(who, "suggest_reorders"),
    call(who, "open_reorder_form"),
    call(who, "list_purchase_orders", { limit: 30 }),
    call(who, "show_inventory_dashboard"),
  ]);
  return JSON.stringify(parts);
};

beforeAll(async () => {
  acme = await makeCompany("iso-acme", "hardware");
  gamma = await makeCompany("iso-gamma", "grocery");
  acmeStaff = (await addStaff(acme, "iso-staff")).tokens;
  // Each company has an order of its own, and a note only it wrote.
  await call(acme.tokens, "create_purchase_order", { supplier: "Lahore Fasteners", lines: [{ sku: "HW-001", quantity: 50 }], note: "acme-only-note" });
  await call(gamma.tokens, "create_purchase_order", { supplier: "Sindh Dairy Farms", lines: [{ sku: "GR-103", quantity: 120 }], note: "gamma-only-note" });
  await call(acme.tokens, "update_company_settings", { currency: "USD", approval_limit: 0 });
  await call(gamma.tokens, "update_company_settings", { currency: "EUR", approval_limit: 999 });
});

describe("what each company sees through the tools", () => {
  it("never shows a company the other's products, suppliers, orders or figures", async () => {
    const mine = await everything(acme.tokens);
    const theirs = await everything(gamma.tokens);
    expect(mine).toMatch(ACME_WORDS);
    expect(mine).not.toMatch(GAMMA_WORDS);
    expect(mine).not.toContain("gamma-only-note");
    expect(theirs).toMatch(GAMMA_WORDS);
    expect(theirs).not.toMatch(ACME_WORDS);
    expect((await call(acme.tokens, "get_company_settings")).structuredContent).toEqual({ currency: "USD", approvalLimit: 0 });
    expect((await call(gamma.tokens, "get_company_settings")).structuredContent).toEqual({ currency: "EUR", approvalLimit: 999 });
  });

  it("finds no product, supplier or order of another company by its name, SKU or number", async () => {
    expect((await call(acme.tokens, "get_product", { product: "GR-101" })).isError).toBe(true);
    expect((await call(acme.tokens, "get_product", { product: "Basmati rice 5kg" })).isError).toBe(true);
    expect((await call(acme.tokens, "list_stock", { search: "Basmati" })).structuredContent.items).toEqual([]);
    const supplier = await call(acme.tokens, "create_purchase_order", { supplier: "Sindh Dairy Farms", lines: [{ sku: "GR-103", quantity: 1 }] });
    expect(supplier.content[0].text).toContain("No supplier named");
    const product = await call(acme.tokens, "create_purchase_order", { supplier: "Lahore Fasteners", lines: [{ sku: "GR-103", quantity: 1 }] });
    expect(product.content[0].text).toContain("No product");
    // Each company numbers its own orders from PO-1001: the number alone reaches only the caller's.
    expect((await call(acme.tokens, "get_purchase_order", { po_no: "PO-1001" })).structuredContent).toMatchObject({ supplier: "Lahore Fasteners", note: "acme-only-note" });
    expect((await call(gamma.tokens, "get_purchase_order", { po_no: "PO-1001" })).structuredContent).toMatchObject({ supplier: "Sindh Dairy Farms", note: "gamma-only-note" });
  });

  it("lets a company change only its own orders and stock", async () => {
    // Gamma cancels its PO-1001; Acme's PO-1001 is untouched.
    expect((await call(gamma.tokens, "cancel_purchase_order", { po_no: "PO-1001" })).structuredContent.status).toBe("cancelled");
    expect((await call(acme.tokens, "get_purchase_order", { po_no: "PO-1001" })).structuredContent.status).toBe("pending_approval");
    expect((await call(acme.tokens, "approve_purchase_order", { po_no: "PO-1001" })).structuredContent.status).toBe("approved");
    expect((await sql("SELECT status FROM purchase_orders WHERE org_id = $1", [gamma.org]))[0].status).toBe("cancelled");
    expect((await call(acme.tokens, "record_stock_movement", { product: "GR-101", delta: -1, reason: "sold" })).isError).toBe(true);
    expect((await sql("SELECT count(*)::int AS n FROM stock_movements WHERE org_id = $1 AND created_by <> 'seed'", [gamma.org]))[0].n).toBe(0);
  });

  it("takes no company or user id as input, anywhere", async () => {
    const tools = (await rpc(acme.tokens, "tools/list")).result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
    expect(tools.length).toBeGreaterThan(15);
    for (const tool of tools) {
      // Listing members, inviting and removing take an email: that is a person to invite, not an identity to act as.
      for (const field of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(field, `${tool.name}.${field}`).not.toMatch(/^(org|organization|company|tenant|user|member)(_?id)?$/i);
        expect(field, `${tool.name}.${field}`).not.toMatch(/org_?id|company_?id|tenant_?id|user_?id/i);
      }
    }
    // A company id sneaked into a call changes nothing: the field is ignored.
    const sneaky = await call(acme.tokens, "list_stock", { org_id: gamma.org, orgId: gamma.org, company: gamma.org });
    expect(JSON.stringify(sneaky)).not.toMatch(GAMMA_WORDS);
  });

  it("keeps each person's draft, write limit and confirmations to themselves", async () => {
    await call(acmeStaff, "add_to_po_draft", { supplier: "Lahore Fasteners", product: "HW-002", quantity: 5 });
    expect((await call(acme.tokens, "view_po_draft")).structuredContent.state).toBe("empty");
    expect((await call(gamma.tokens, "view_po_draft")).structuredContent.state).toBe("empty");
    expect((await call(acmeStaff, "view_po_draft")).structuredContent.lines).toEqual([{ sku: "HW-002", quantity: 5 }]);
  });
});

describe("names and keys", () => {
  it("builds every key and object name from the verified company", () => {
    expect(tenantKey({ orgId: "abc" }, "settings")).toBe("org:abc:settings");
    expect(tenantObjectName({ orgId: "abc", userId: "u1" })).toBe("org:abc:user:u1");
    expect(() => tenantKey({ orgId: "a:b" }, "x")).toThrow();
  });

  it("caches settings only under the company's own key", async () => {
    await call(acme.tokens, "get_company_settings");
    await call(gamma.tokens, "get_company_settings");
    const keys = (await env.CONFIG.list()).keys.map((k) => k.name);
    expect(keys).toContain(`org:${acme.org}:settings`);
    expect(keys).toContain(`org:${gamma.org}:settings`);
    for (const key of keys) expect(key).toMatch(/^org:[^:]+:/);
    expect(await env.CONFIG.get(`org:${acme.org}:settings`)).not.toContain("EUR");
  });
});

describe("the database itself", () => {
  const readAs = (orgId: string, query: string) =>
    forTenant({ orgId, connectionString: env.HYPERDRIVE.connectionString }, async (q) => q<Record<string, unknown>>(query, []));

  it("shows a company only its own rows even when the query forgets to filter", async () => {
    // npm run test:queries signs in as a superuser, which no policy binds. There the queries' own filters carry the test.
    if (urls.TEST_BYPASS) return;
    for (const table of ["suppliers", "products", "supplier_products", "stock_movements", "purchase_orders", "purchase_order_lines", "company_settings", "audit_log"]) {
      const rows = await readAs(acme.org, `SELECT DISTINCT org_id FROM ${table}`);
      expect(rows.map((r) => r.org_id), table).toEqual([acme.org]);
    }
  });

  it("shows nothing at all when no company is set, or an empty one", async () => {
    if (urls.TEST_BYPASS) return;
    await withClient(urls.TEST_APP_URL, async (client) => {
      expect((await client.query("SELECT 1 FROM products")).rows).toEqual([]);
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', '', true)");
      expect((await client.query("SELECT 1 FROM products")).rows).toEqual([]);
      await client.query("ROLLBACK");
    });
  });

  it("refuses to write a row for another company, even as the table owner", async () => {
    if (urls.TEST_BYPASS) return;
    await withClient(urls.TEST_OWNER_URL, async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [acme.org]);
      await expect(
        client.query("INSERT INTO suppliers (org_id, name) VALUES ($1, 'Smuggled')", [gamma.org]),
      ).rejects.toThrow(/row-level security/);
      await client.query("ROLLBACK");
    });
  });

  it("cannot point one company's row at another company's product, because every key carries the company", async () => {
    const [{ po_id }] = await sql("SELECT po_id FROM purchase_orders WHERE org_id = $1 LIMIT 1", [acme.org]);
    const [{ product_id }] = await sql("SELECT product_id FROM products WHERE org_id = $1 LIMIT 1", [gamma.org]);
    await expect(
      sql("INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, 1, 1)", [acme.org, po_id, product_id]),
    ).rejects.toThrow(/foreign key/);
    await expect(
      sql("INSERT INTO stock_movements (org_id, product_id, delta, reason, created_by) VALUES ($1, $2, 1, 'count', 'x')", [acme.org, product_id]),
    ).rejects.toThrow(/foreign key/);
  });

  it("has row-level security forced on every business table, and the connector role is not a superuser", async () => {
    const unforced = await sql(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'inventory' AND c.relkind = 'r' AND NOT c.relforcerowsecurity
         AND c.relname NOT IN ('plans', 'schema_migrations')`,
    );
    expect(unforced).toEqual([]);
    const [role] = await sql("SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname = 'stockroom_app'");
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
  });

  it("gives the connector role no way to change or remove the ledger or the audit log", async () => {
    if (urls.TEST_BYPASS) return;
    await withClient(urls.TEST_APP_URL, async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [acme.org]);
      await client.query("SAVEPOINT a");
      await expect(client.query("UPDATE stock_movements SET delta = 999")).rejects.toThrow(/permission denied/);
      await client.query("ROLLBACK TO a");
      await expect(client.query("DELETE FROM audit_log")).rejects.toThrow(/permission denied/);
      await client.query("ROLLBACK TO a").catch(() => {});
      await client.query("ROLLBACK");
    });
  });
});

describe("a person who leaves", () => {
  it("loses access on the next call, and cannot use the old token again", async () => {
    const company = await makeCompany("iso-leaver", "grocery");
    const leaver = await addStaff(company, "iso-leaver-staff");
    expect((await call(leaver.tokens, "list_stock")).isError).toBeFalsy();
    await env.DB.prepare("DELETE FROM member WHERE userId = ? AND organizationId = ?").bind(leaver.browser.userId, company.org).run();
    const response = await rpc(leaver.tokens, "tools/call", { name: "list_stock", arguments: {} }, "list_stock").catch((e: Error) => e);
    expect(response instanceof Error ? response.message : JSON.stringify(response)).toMatch(/401|No longer a member|Unexpected reply/);
    void once;
  });
});
