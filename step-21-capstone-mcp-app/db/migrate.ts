import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Client } from "pg";

/**
 * Applies the numbered files in order, each exactly once, each in its own
 * transaction, and records them in inventory.schema_migrations. Returns the names
 * applied now. A change to the schema is a new file, never an edit to an old one.
 */
export async function migrate(client: Client, directory: string): Promise<string[]> {
  // Two runs at once would both try the same file. The lock makes one wait.
  await client.query("SELECT pg_advisory_lock(hashtext('inventory.schema_migrations'))");
  try {
    await client.query("CREATE SCHEMA IF NOT EXISTS inventory");
    await client.query(`CREATE TABLE IF NOT EXISTS inventory.schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ name: string }>("SELECT name FROM inventory.schema_migrations");
    const done = new Set(rows.map((r) => r.name));
    const applied: string[] = [];
    for (const name of readdirSync(directory).filter((f) => /^\d+_.+\.sql$/.test(f)).sort()) {
      if (done.has(name)) continue;
      await client.query("BEGIN");
      try {
        await client.query(readFileSync(join(directory, name), "utf8"));
        await client.query("INSERT INTO inventory.schema_migrations (name) VALUES ($1)", [name]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${name} failed: ${(error as Error).message}`);
      }
      applied.push(name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('inventory.schema_migrations'))");
  }
}
