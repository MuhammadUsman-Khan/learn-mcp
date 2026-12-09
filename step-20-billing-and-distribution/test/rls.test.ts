// What the database itself enforces, whatever the tools do. Skipped in the
// bypass run, which switches this protection off on purpose.
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { seed, sql, urls, withClient } from "./database";

const A = "rls-company-a";
const B = "rls-company-b";
const BUSINESS = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "imports", "import_rows", "reports", "event_outbox", "audit_log"];

// Source files, read at build time.
const sources = import.meta.glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true });

const as = (orgId: string, text: string, params: unknown[] = [], mode: "read" | "write" = "read") =>
  forTenant({ connectionString: urls.TEST_APP_URL, orgId }, (query) => query(text, params), mode);

/** Runs a statement as one role, with a company or none, and always rolls back. */
const rolledBack = (url: string, orgId: string | null, text: string, params: unknown[] = []) =>
  withClient(url, async (client) => {
    await client.query("BEGIN");
    try {
      if (orgId !== null) await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await client.query(text, params);
    } finally {
      await client.query("ROLLBACK");
    }
  });

describe.skipIf(urls.TEST_BYPASS)("row-level security", () => {
  beforeAll(async () => {
    await seed("demo-karachi", A);
    await seed("demo-lahore", B);
    for (const org of [A, B]) {
      const id = crypto.randomUUID();
      await sql("INSERT INTO imports (org_id, import_id, user_id, total) VALUES ($1, $2, 'someone', 1)", [org, id]);
      await sql("INSERT INTO import_rows (org_id, import_id, n, status) VALUES ($1, $2, 1, 'done')", [org, id]);
      await sql("INSERT INTO reports (org_id, report_id, user_id, year) VALUES ($1, $2, 'someone', 2026)", [org, id]);
      await sql("INSERT INTO event_outbox (org_id, event_id, seq, name, dedupe_key, user_id, data) VALUES ($1, $2, 1, 'order.created', 'order:x', 'someone', '{}')", [org, id]);
      await sql("INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, 'someone', $2, 'x', 'ok', 1)", [org, id]);
    }
  });

  it("gives the connector role no way around it", async () => {
    const [role] = await sql(
      `SELECT rolbypassrls, rolsuper, rolcreaterole, rolcreatedb,
         (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS memberships
       FROM pg_roles r WHERE rolname = 'stockroom_app'`,
    );
    expect(role).toEqual({
      rolbypassrls: false,
      rolsuper: false,
      rolcreaterole: false,
      rolcreatedb: false,
      memberships: 0,
    });
    const [who] = (await rolledBack(urls.TEST_APP_URL, null, "SELECT current_user AS name")).rows;
    expect(who.name).toBe("stockroom_app");
  });

  // Read from the catalog, so a table added later is checked too.
  it("is enabled, forced and checked on every table with an org_id", async () => {
    const tables = await sql(
      `SELECT c.oid::regclass::text AS name, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
         (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies,
         (SELECT bool_and(p.polroles = '{0}' AND p.polpermissive AND p.polcmd = '*'
            AND pg_get_expr(p.polqual, c.oid) LIKE '%org_id = current_setting(''app.tenant_id''%'
            AND pg_get_expr(p.polwithcheck, c.oid) = pg_get_expr(p.polqual, c.oid))
          FROM pg_policy p WHERE p.polrelid = c.oid) AS tenant_policy
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'org_id' AND NOT a.attisdropped
       WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')`,
    );
    expect(tables).toHaveLength(23);
    for (const { name, ...state } of tables) {
      // The one exception: the Stripe webhook's lookup by id (migration 017, tested in billing.test.ts).
      if (name.endsWith("stripe_refs")) expect(state, name).toMatchObject({ enabled: true, forced: true, policies: 2 });
      else expect(state, name).toEqual({ enabled: true, forced: true, policies: 1, tenant_policy: true });
    }
  });

  it("lets neither role TRUNCATE, and the connector change no schema", async () => {
    const rights = await sql(
      `SELECT c.oid::regclass::text AS name, r.role,
         has_table_privilege(r.role, c.oid, 'TRUNCATE') AS truncate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN (VALUES ('stockroom_app'), ('stockroom_owner')) AS r(role)
       WHERE c.relkind IN ('r', 'p') AND n.nspname IN ('public', 'staging')`,
    );
    expect(rights.filter((r) => r.truncate)).toEqual([]);
    for (const statement of [
      "TRUNCATE order_items",
      "CREATE TABLE public.mine (x int)",
      "ALTER TABLE orders DISABLE ROW LEVEL SECURITY",
      "DROP POLICY tenant_isolation ON orders",
      "DELETE FROM order_items",
      "UPDATE products SET list_price = 0",
      "UPDATE imports SET user_id = 'x'",
      "UPDATE import_rows SET status = 'done'",
      "UPDATE reports SET user_id = 'x'",
      "DELETE FROM reports",
      "SELECT * FROM schema_migrations",
      "SELECT * FROM staging.sales_1nf",
    ]) {
      await expect(rolledBack(urls.TEST_APP_URL, A, statement), statement).rejects.toThrow(
        /permission denied|must be owner/,
      );
    }
    // A table the owner makes later starts without TRUNCATE too.
    await withClient(urls.TEST_OWNER_URL, async (client) => {
      await client.query("BEGIN");
      await client.query("CREATE TABLE public.later (x int)");
      const { rows } = await client.query("SELECT has_table_privilege('public.later', 'TRUNCATE') AS truncate");
      await client.query("ROLLBACK");
      expect(rows).toEqual([{ truncate: false }]);
    });
  });

  it("exposes no SECURITY DEFINER function, unsafe view or materialized view", async () => {
    const functions = await sql(
      `SELECT p.oid::regprocedure::text AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND has_function_privilege('stockroom_app', p.oid, 'EXECUTE')`,
    );
    const views = await sql(
      `SELECT c.oid::regclass::text AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind IN ('v', 'm') AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND has_any_column_privilege('stockroom_app', c.oid, 'SELECT')
         AND (c.relkind = 'm'
           OR NOT coalesce(c.reloptions, '{}') && ARRAY['security_invoker=true', 'security_invoker=on'])`,
    );
    expect([...functions, ...views]).toEqual([]);
  });

  it.each(BUSINESS)("%s: shows A its own rows only, with no WHERE clause at all", async (table) => {
    expect(await as(A, `SELECT DISTINCT org_id FROM ${table}`)).toEqual([{ org_id: A }]);
    expect(await as(A, `SELECT 1 FROM ${table} WHERE org_id = $1`, [B])).toEqual([]);
  });

  it.each(BUSINESS)("%s: shows nothing when no company is set, even to the owner", async (table) => {
    for (const orgId of [null, ""]) {
      expect((await rolledBack(urls.TEST_APP_URL, orgId, `SELECT 1 FROM ${table}`)).rowCount).toBe(0);
    }
    // FORCE binds the owner too.
    expect((await rolledBack(urls.TEST_OWNER_URL, null, `SELECT 1 FROM ${table}`)).rowCount).toBe(0);
  });

  // Tried on every table as the owner, which has the right to write to all of them.
  it.each(BUSINESS)("%s: refuses to write a row for another company", async (table) => {
    const copy = `INSERT INTO ${table} SELECT (json_populate_record(t, $1)).* FROM ${table} t LIMIT 1`;
    await expect(rolledBack(urls.TEST_OWNER_URL, A, copy, [{ org_id: B }])).rejects.toThrow(/row-level security/);
    await expect(rolledBack(urls.TEST_OWNER_URL, A, `UPDATE ${table} SET org_id = $1`, [B])).rejects.toThrow(
      /row-level security/,
    );
    expect((await rolledBack(urls.TEST_OWNER_URL, A, `DELETE FROM ${table} WHERE org_id = $1`, [B])).rowCount).toBe(0);
  });

  it("refuses the connector an order or a line for another company", async () => {
    const [customer] = await sql("SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1", [B]);
    const [line] = await sql(
      `SELECT o.order_id, p.product_id FROM orders o JOIN products p ON p.org_id = o.org_id
       WHERE o.org_id = $1 AND NOT EXISTS (SELECT 1 FROM order_items i
         WHERE i.org_id = o.org_id AND i.order_id = o.order_id AND i.product_id = p.product_id) LIMIT 1`,
      [B],
    );
    await expect(
      as(
        A,
        "INSERT INTO orders (org_id, order_no, customer_id, order_date) VALUES ($1, 'EVIL-1', $2, '2026-11-01')",
        [B, customer.customer_id],
        "write",
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(
        A,
        "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 1, 1)",
        [B, line.order_id, line.product_id],
        "write",
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("forgets the company when the transaction ends, on the same connection", async () => {
    await withClient(urls.TEST_APP_URL, async (client) => {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [A]);
      expect((await client.query("SELECT 1 FROM orders")).rowCount).toBeGreaterThan(0);
      await client.query("COMMIT");
      expect((await client.query("SELECT 1 FROM orders")).rowCount).toBe(0);
    });
  });

  it("opens database connections in one file only", () => {
    const importers = Object.entries(sources)
      .filter(([, code]) => /^import (?!type)[^;]*from "pg";/m.test(code as string))
      .map(([path]) => path);
    expect(Object.keys(sources).length).toBeGreaterThan(5);
    expect(importers).toEqual(["../src/db.ts"]);
  });
});
