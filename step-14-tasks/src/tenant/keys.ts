// Names and messages that carry the company. Everything this server stores or
// sends outside Postgres is named here, so two companies can never share it.
import { z } from "zod";

type Who = { orgId: string; userId: string };

// ":" separates the parts, so a part may not contain one: otherwise a value
// could be built to land inside another name.
const part = (value: string) => {
  if (!value || value.includes(":")) throw new Error("A key part must be non-empty and have no ':'");
  return value;
};

/** A KV or cache key, also used as the company field in logs: org:<orgId>:... */
export const tenantKey = (ctx: Pick<Who, "orgId">, ...parts: string[]) =>
  ["org", ctx.orgId, ...parts].map(part).join(":");

/** The name of one person's Durable Object in one company (step 11). */
export const tenantObjectName = (ctx: Who) => tenantKey(ctx, "user", ctx.userId);

/**
 * Travels with every queue message, Workflow run, task and event. It says who
 * asked, not what they may do: the handler checks membership and role again.
 */
export const TenantEnvelope = z.strictObject({
  orgId: z.string().min(1),
  userId: z.string().min(1),
  requestId: z.string().min(1),
});
export type TenantEnvelope = z.infer<typeof TenantEnvelope>;

export const envelopeOf = ({ orgId, userId, requestId }: TenantEnvelope): TenantEnvelope => ({
  orgId,
  userId,
  requestId,
});
