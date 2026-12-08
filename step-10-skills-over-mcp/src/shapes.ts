// The shapes of structuredContent. The tools declare them as output schemas and
// the widgets check what arrives against the same ones, so this file imports
// nothing from the Worker.
import { z } from "zod";

export const Order = z.object({
  order_no: z.string(),
  order_date: z.string(),
  customer: z.string(),
  customer_email: z.string(),
  total: z.number(),
  items: z.array(z.object({ product: z.string(), quantity: z.number(), unit_price: z.number() })),
});
export type Order = z.infer<typeof Order>;

export const OrderList = z.object({
  orders: z.array(Order),
  nextCursor: z.string().nullable(),
  currency: z.literal("PKR"),
});
export type OrderList = z.infer<typeof OrderList>;

export const SavedOrder = z.object({ order: Order, currency: z.literal("PKR") });

export const GroupBy = z.enum(["month", "product", "customer"]);
export const SummaryRow = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
export const SalesSummary = z.object({
  group_by: GroupBy,
  rows: z.array(SummaryRow),
  totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }),
  groups: z.number().describe("How many groups there are in all"),
  truncated: z.boolean(),
  currency: z.literal("PKR"),
});
export type SalesSummary = z.infer<typeof SalesSummary>;

export const OrderFormStart = z.object({
  today: z.string(),
  customer: z.string(),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
});
export type OrderFormStart = z.infer<typeof OrderFormStart>;

export const OrderOptions = z.object({
  kind: z.enum(["customer", "product"]),
  options: z.array(z.object({ value: z.string(), label: z.string() })),
  truncated: z.boolean(),
});
