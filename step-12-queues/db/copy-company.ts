import type { Client } from "pg";

export const DEMO_COMPANIES = ["demo-karachi", "demo-lahore"] as const;
export type DemoCompany = (typeof DEMO_COMPANIES)[number];

// Parents before children, so every foreign key finds its row. The ids can stay
// the same because the company is part of every key.
const COPIES = [
  ["staging.flat_sales", `row_no, order_no, order_date, customer_name, customer_email,
     customer_city, product_name, category_name, unit_price, quantity`],
  ["public.customers", "customer_id, email, name, city"],
  ["public.categories", "category_id, name"],
  ["public.products", "product_id, category_id, name, list_price, description, description_embedding"],
  ["public.orders", "order_id, order_no, customer_id, order_date"],
  ["public.order_items", "order_id, product_id, quantity, unit_price"],
] as const;

/**
 * Copies a demo company's sample data into a company that has none yet.
 *
 * Row-level security is forced, so even the owner sees one company at a time:
 * read as the demo company, switch, then write as the new one. The org_id
 * filters stay, because Neon's owner role bypasses row-level security.
 */
export async function copyCompany(client: Client, from: DemoCompany, to: string): Promise<void> {
  if (!DEMO_COMPANIES.includes(from)) throw new Error(`Unknown demo company: ${from}`);
  if (!/^[A-Za-z0-9_-]+$/.test(to) || to.startsWith("demo-")) {
    throw new Error("Give your own company's id, as stored in D1");
  }
  const actAs = (orgId: string) => client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query("BEGIN");
  try {
    await actAs(to);
    const existing = await client.query(
      `SELECT 1 FROM public.customers WHERE org_id = $1
       UNION ALL SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1`,
      [to],
    );
    // Never overwrite or mix: seeding twice is refused.
    if (existing.rowCount) throw new Error(`Company ${to} already has sales data. Nothing was changed.`);
    for (const [table, columns] of COPIES) {
      await actAs(from);
      const { rows } = await client.query<{ rows: string }>(
        `SELECT coalesce(json_agg(t), '[]')::text AS rows
         FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1) t`,
        [from],
      );
      await actAs(to);
      await client.query(
        `INSERT INTO ${table} (org_id, ${columns})
         SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2)`,
        [to, rows[0]!.rows],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
