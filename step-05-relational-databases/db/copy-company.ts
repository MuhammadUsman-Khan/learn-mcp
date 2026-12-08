import type { Client } from "pg";

export const DEMO_COMPANIES = ["demo-karachi", "demo-lahore"] as const;
export type DemoCompany = (typeof DEMO_COMPANIES)[number];

// Parents before children, so every foreign key finds its row. The ids can stay
// the same because the company is part of every key.
const COPIES = [
  `staging.flat_sales (org_id, row_no, order_no, order_date, customer_name, customer_email,
     customer_city, product_name, category_name, unit_price, quantity)`,
  "public.customers (org_id, customer_id, email, name, city)",
  "public.categories (org_id, category_id, name)",
  "public.products (org_id, product_id, category_id, name, list_price)",
  "public.orders (org_id, order_id, order_no, customer_id, order_date)",
  "public.order_items (org_id, order_id, product_id, quantity, unit_price)",
];

/** Copies a demo company's sample data into a company that has none yet. */
export async function copyCompany(client: Client, from: DemoCompany, to: string): Promise<void> {
  if (!DEMO_COMPANIES.includes(from)) throw new Error(`Unknown demo company: ${from}`);
  if (!/^[A-Za-z0-9_-]+$/.test(to) || to.startsWith("demo-")) {
    throw new Error("Give your own company's id, as stored in D1");
  }
  await client.query("BEGIN");
  try {
    const existing = await client.query(
      `SELECT 1 FROM public.customers WHERE org_id = $1
       UNION ALL SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1`,
      [to],
    );
    // Never overwrite or mix: seeding twice is refused.
    if (existing.rowCount) throw new Error(`Company ${to} already has sales data. Nothing was changed.`);
    for (const target of COPIES) {
      const [table, list] = [target.slice(0, target.indexOf(" ")), target.slice(target.indexOf("(") + 1, -1)];
      const columns = list.replace(/^\s*org_id,/, "");
      await client.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM ${table} WHERE org_id = $2`,
        [to, from],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
