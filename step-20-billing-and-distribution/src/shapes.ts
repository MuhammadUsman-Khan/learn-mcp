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

export const DraftView = z.object({
  customer: z.string().nullable(),
  items: z.array(z.object({ product: z.string(), quantity: z.number() })),
  state: z.enum(["empty", "open", "submitting"]),
  expiresAt: z.string().nullable(),
});

// The dashboard: a closed list of parts. The model picks the parts; every figure
// in them is filled in by the server and checked against these shapes, both on
// the way out (output schema) and in the widget.
export const Metric = z.enum(["revenue", "orders", "units", "average_order_value"]);
const Range = { from: z.string().nullable(), to: z.string().nullable() };
const MonthRevenue = z.strictObject({ month: z.string(), revenue: z.number() });

export const DashboardPart = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("kpi"),
    ...Range,
    previousFrom: z.string().nullable(),
    previousTo: z.string().nullable(),
    cards: z.array(z.strictObject({ metric: Metric, value: z.number(), previous: z.number().nullable() })),
  }),
  z.strictObject({ type: z.literal("chart"), ...Range, summary: SalesSummary }),
  z.strictObject({ type: z.literal("table"), ...Range, orders: z.array(Order), more: z.boolean() }),
  z.strictObject({
    type: z.literal("forecast"),
    history: z.array(MonthRevenue),
    projected: z.array(MonthRevenue),
    note: z.string(),
  }),
  z.strictObject({ type: z.literal("draft"), draft: DraftView }),
  z.strictObject({
    type: z.literal("import_status"),
    latest: z
      .strictObject({
        state: z.string(),
        totalRows: z.number(),
        rowsDone: z.number(),
        rowsFailed: z.number(),
        rowsNotProcessed: z.number(),
      })
      .nullable(),
  }),
  z.strictObject({
    type: z.literal("report"),
    latest: z
      .strictObject({
        runId: z.string(),
        from: z.string(),
        to: z.string(),
        state: z.string(),
        currentStep: z.string(),
        reason: z.string().nullable(),
        totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }).nullable(),
      })
      .nullable(),
  }),
  z.strictObject({ type: z.literal("order_form"), form: OrderFormStart }),
]);
export type DashboardPart = z.infer<typeof DashboardPart>;

export const Dashboard = z.strictObject({
  title: z.string(),
  currency: z.literal("PKR"),
  parts: z.array(DashboardPart),
});
export type Dashboard = z.infer<typeof Dashboard>;

/** What get_my_plan returns and its screen shows. */
export const MyPlan = z.object({
  plan: z.string().nullable(),
  used: z.number(),
  limit: z.number(),
  left: z.number(),
  resetsOn: z.string(),
  upgrade: z.object({ plan: z.string(), units: z.number(), usdPerMonth: z.number(), url: z.string().nullable() }).nullable(),
});
export type MyPlan = z.infer<typeof MyPlan>;
