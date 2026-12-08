// The one place that turns a company into a database. Nothing outside
// src/tenant reads a Hyperdrive binding.
import { BINDINGS, SHARED, type DatabaseBinding } from "../../db/databases";
import { forTenant } from "../db";

export type Databases = Record<DatabaseBinding, Hyperdrive>;
export type Placement = { tier: "shared" | "enterprise"; database: DatabaseBinding };

const isBinding = (name: string): name is DatabaseBinding => (BINDINGS as string[]).includes(name);

/** The binding's address. An unknown or missing one fails: it never falls back to the shared database. */
export function connectionStringFor(env: Databases, database: string): string {
  const connectionString = isBinding(database) ? env[database]?.connectionString : undefined;
  if (!connectionString) throw new Error("No database is configured for this company");
  return connectionString;
}

/** Where the company's data lives, from the registry in the shared database. Never cached. */
export async function placementOf(env: Databases, orgId: string): Promise<Placement> {
  const [row] = await forTenant({ connectionString: connectionStringFor(env, SHARED), orgId }, (query) =>
    query<{ tier: Placement["tier"]; db_binding: string }>(
      "SELECT tier, db_binding FROM tenants WHERE org_id = $1",
      [orgId],
    ),
  );
  if (!row) return { tier: "shared", database: SHARED };
  if (!isBinding(row.db_binding)) throw new Error("The registry names a database this server does not have");
  return { tier: row.tier, database: row.db_binding };
}
