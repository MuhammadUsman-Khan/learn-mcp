// The one place that turns a Hyperdrive binding into an address. Nothing outside
// src/tenant reads a Hyperdrive binding. Stockroom Inventory has one shared
// database, so every company gets the same address and row-level security keeps
// the companies apart.
import { SHARED, type DatabaseBinding } from "../../db/databases";

export type Databases = Record<DatabaseBinding, Hyperdrive>;

/** The binding's address. A missing one fails: it never falls back to anything else. */
export function connectionStringFor(env: Databases, database: string = SHARED): string {
  const connectionString = (env as Partial<Record<string, Hyperdrive>>)[database]?.connectionString;
  if (!connectionString) throw new Error("No database is configured");
  return connectionString;
}
