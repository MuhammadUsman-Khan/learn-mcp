// One tenant context per request: who is calling, for which company, with what
// role, and where that company's data lives. The company comes from the verified
// token, the role from the member table, the tier from the registry. Nothing
// comes from what the model sends.
import { z } from "zod";
import { BINDINGS } from "../../db/databases";
import { Identity, membershipRole } from "../identity";
import type { TenantEnvelope } from "./keys";
import { connectionStringFor, placementOf, type Databases } from "./router";

const Resolved = Identity.extend({
  tier: z.enum(["shared", "enterprise"]),
  database: z.enum(BINDINGS),
  requestId: z.uuid(),
});
export type Resolved = z.infer<typeof Resolved>;

/** What every handler gets. Handlers never branch on tier or database. */
export type Tenant = Resolved & { connectionString: string };

/** Null if the user is not in the company right now. Throws if the registry cannot be read. */
export async function resolveTenant(
  env: Databases & { DB: D1Database },
  userId: string,
  orgId: string,
): Promise<Resolved | null> {
  // Read on every request, so removal and demotion act on the next call.
  const role = await membershipRole(env.DB, userId, orgId);
  if (!role) return null;
  return Resolved.parse({
    userId,
    orgId,
    role,
    requestId: crypto.randomUUID(),
    ...(await placementOf(env, orgId)),
  });
}

/**
 * Who a background message acts for, read afresh. The role is null if the person
 * has left the company. Throws if D1 or the registry cannot be read.
 */
export async function resolveJob(env: Databases & { DB: D1Database }, { orgId, userId }: TenantEnvelope) {
  const role = await membershipRole(env.DB, userId, orgId);
  const { database } = await placementOf(env, orgId);
  return { orgId, userId, role, connectionString: connectionStringFor(env, database) };
}
export type Job = Awaited<ReturnType<typeof resolveJob>>;

/** A company's database with no person behind the work, for the service's own jobs. */
export async function resolveCompany(env: Databases, orgId: string) {
  const { database } = await placementOf(env, orgId);
  return { orgId, connectionString: connectionStringFor(env, database) };
}

/** Turns what the gate passed along into the context. Throws if a request skipped the gate. */
export function openTenant(env: Databases, passed: unknown): Tenant {
  const resolved = Resolved.parse(passed);
  return { ...resolved, connectionString: connectionStringFor(env, resolved.database) };
}
