// One tenant context per request: who is calling, for which company and with what
// role. The company comes from the verified token, the role from the member
// table. Nothing comes from what the model sends.
import { z } from "zod";
import { Identity, membershipRole } from "../identity";
import { connectionStringFor, type Databases } from "./router";

const Resolved = Identity.extend({ requestId: z.uuid() });
export type Resolved = z.infer<typeof Resolved>;

/** What every handler gets. */
export type Tenant = Resolved & { connectionString: string };

/** Null if the user is not in the company right now. */
export async function resolveTenant(env: { DB: D1Database }, userId: string, orgId: string): Promise<Resolved | null> {
  // Read on every request, so removal and demotion act on the next call.
  const role = await membershipRole(env.DB, userId, orgId);
  if (!role) return null;
  return Resolved.parse({ userId, orgId, role, requestId: crypto.randomUUID() });
}

/** Turns what the gate passed along into the context. Throws if a request skipped the gate. */
export function openTenant(env: Databases, passed: unknown): Tenant {
  return { ...Resolved.parse(passed), connectionString: connectionStringFor(env) };
}
