// What a run is started with, what approves it, and what a saved report holds.
import { z } from "zod";
import { Identity } from "../identity";
import { TenantEnvelope } from "../tenant/keys";

export const APPROVAL_EVENT = "report-approval"; // event types may not contain "."
export const APPROVAL_DAYS = 7;

export const ReportParams = z.strictObject({
  // The ids must be safe to put in keys and logs.
  envelope: TenantEnvelope.extend({ orgId: Identity.shape.orgId, userId: Identity.shape.userId }),
  year: z.number().int().min(2000).max(2100),
});
export type ReportParams = z.infer<typeof ReportParams>;

/** Who approved. It says who, not that they may: the publish step checks that. */
export const Approval = z.strictObject({ approverId: Identity.shape.userId });
export type Approval = z.infer<typeof Approval>;

const Figures = z.object({ orders: z.number(), units: z.number(), revenue: z.number() });
const Named = Figures.extend({ name: z.string() });

export const Report = z.object({
  year: z.number(),
  currency: z.literal("PKR"),
  totals: Figures,
  months: z.array(Figures.extend({ month: z.string() })),
  products: z.array(Named),
  customers: z.array(Named),
});
export type Report = z.infer<typeof Report>;
