// What travels on the events queue: the step 7 envelope and IDs, no payload. The
// consumer reads the event again under that company's row-level security.
// "fanout": find who in the company subscribed (userId: who made the change).
// "deliver": send to one subscription (userId: who will receive it).
import { z } from "zod";
import { Identity } from "../identity";
import { TenantEnvelope } from "../tenant/keys";

const envelope = TenantEnvelope.extend({ orgId: Identity.shape.orgId, userId: Identity.shape.userId });

export const EventMessage = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fanout"), envelope, eventId: z.uuid() }),
  z.strictObject({ kind: z.literal("deliver"), envelope, eventId: z.uuid(), subscriptionId: z.string().max(64) }),
]);
export type EventMessage = z.infer<typeof EventMessage>;
