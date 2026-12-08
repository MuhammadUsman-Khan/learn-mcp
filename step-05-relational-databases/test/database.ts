// Direct access to the test database, for setting data up and checking answers.
import { env } from "cloudflare:workers";
import { Client } from "pg";
import { copyCompany, type DemoCompany } from "../db/copy-company";

async function withClient<T>(work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: env.DATABASE_URL });
  client.on("error", (error) => console.error("test database connection:", error.message));
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export const seed = (from: DemoCompany, to: string) => withClient((c) => copyCompany(c, from, to));

// any: rows are read field by field in the tests.
export const sql = (text: string, params: unknown[] = []): Promise<any[]> =>
  withClient(async (c) => (await c.query(text, params)).rows);
