// What a run is started with, what approves it, and what a saved report holds.
import { z } from "zod";
import { Identity } from "../identity";
import { TenantEnvelope } from "../tenant/keys";

export const APPROVAL_EVENT = "report-approval"; // event types may not contain "."
export const APPROVAL_DAYS = 7;
export const CONFIRM_EVENT = "report-confirmation";
export const CONFIRM_DAYS = 1;
/** A report over more months than this is confirmed by its owner before it runs. */
export const CONFIRM_ABOVE_MONTHS = 12;
export const MAX_MONTHS = 36;

export const ReportParams = z.strictObject({
  // The ids must be safe to put in keys and logs.
  envelope: TenantEnvelope.extend({ orgId: Identity.shape.orgId, userId: Identity.shape.userId }),
  year: z.number().int().min(2000).max(2100),
  // The range: `months` calendar months from `startMonth` of `year`.
  startMonth: z.number().int().min(1).max(12).default(1),
  months: z.number().int().min(1).max(MAX_MONTHS).default(12),
  /** True when the user already confirmed a large report, for clients without Tasks. */
  confirmed: z.boolean().default(false),
});
export type ReportParams = z.infer<typeof ReportParams>;

/** Who approved. It says who, not that they may: the publish step checks that. */
export const Approval = z.strictObject({ approverId: Identity.shape.userId });
export type Approval = z.infer<typeof Approval>;

/** The owner's answer to the size question. The Workflow checks again who answered. */
export const Confirmation = z.strictObject({ userId: Identity.shape.userId, confirmed: z.boolean() });
export type Confirmation = z.infer<typeof Confirmation>;

/** "2026-03" for month `index` (0-based) of a range. */
export const monthAt = (year: number, startMonth: number, index: number) =>
  new Date(Date.UTC(year, startMonth - 1 + index, 1)).toISOString().slice(0, 7);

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
