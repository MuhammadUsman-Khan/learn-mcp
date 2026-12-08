// What travels on the queue: who asked (the step 7 envelope) and which rows.
import { z } from "zod";
import { Identity } from "../identity";
import { TenantEnvelope } from "../tenant/keys";
import { MAX_CELL } from "./csv";

export const BATCH_ROWS = 50;

// Cutting a long cell can split an emoji in half, which jsonb refuses.
const cell = z.string().max(MAX_CELL).transform((s) => s.toWellFormed());

export const ImportMessage = z.strictObject({
  // The ids must be safe to put in keys and logs.
  envelope: TenantEnvelope.extend({ orgId: Identity.shape.orgId, userId: Identity.shape.userId }),
  importId: z.uuid(),
  rows: z
    .array(z.strictObject({ n: z.number().int().min(1), customer: cell, order_date: cell, product: cell, quantity: cell }))
    .min(1)
    .max(BATCH_ROWS),
});
export type ImportMessage = z.input<typeof ImportMessage>;
