// Direct access to the test database, for setting data up and checking answers.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { copyCompany, type DemoCompany } from "../db/copy-company";
import type { DatabaseBinding } from "../db/databases";
import { setTenant } from "../db/set-tenant";

export const urls = env as unknown as {
  TEST_APP_URL: string;
  TEST_OWNER_URL: string;
  TEST_ADMIN_URL: string;
  TEST_ENT_OWNER_URL: string;
  TEST_ENT_ADMIN_URL: string;
  TEST_BYPASS: boolean;
};

export async function withClient<T>(connectionString: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString });
  client.on("error", (error) => console.error("test database connection:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

// Seeding runs as the owner, which forced row-level security binds.
export const seed = (from: DemoCompany, to: string) =>
  withClient(urls.TEST_OWNER_URL, (c) => copyCompany(c, from, to));

// The superuser sees every company, to check what is really stored.
// any: rows are read field by field in the tests.
export const sql = (text: string, params: unknown[] = []): Promise<any[]> =>
  withClient(urls.TEST_ADMIN_URL, async (c) => (await c.query(text, params)).rows);

// The enterprise company's dedicated database.
export const seedDedicated = (from: DemoCompany, to: string) =>
  withClient(urls.TEST_ENT_OWNER_URL, (c) => copyCompany(c, from, to));

export const sqlDedicated = (text: string, params: unknown[] = []): Promise<any[]> =>
  withClient(urls.TEST_ENT_ADMIN_URL, async (c) => (await c.query(text, params)).rows);

// What `npm run tenant:set` does.
export const place = (orgId: string, binding: DatabaseBinding) =>
  withClient(urls.TEST_OWNER_URL, (c) => setTenant(c, orgId, binding));

export const setPlan = (orgId: string, plan: "free" | "pro" | "team") =>
  sql(
    `INSERT INTO company_plans (org_id, plan, changed_at) VALUES ($1, $2, 'epoch')
     ON CONFLICT (org_id) DO UPDATE SET plan = excluded.plan`,
    [orgId, plan],
  );
