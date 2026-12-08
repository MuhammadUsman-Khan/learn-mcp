// get_sales_summary: totals computed in the database, so the model never has to
// page through orders and add them up. The query pieces are the ones behind
// answer_business_question.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "./db";
import type { Identity } from "./identity";
import { optionalDate } from "./orders";
import { LINES_BETWEEN, REVENUE } from "./questions";
import { failed, READ_ONLY, rowLines, text, UNAVAILABLE, withDatabase } from "./reply";

const GroupBy = z.enum(["month", "product", "customer"]);

// Three fixed statements: nothing from the caller becomes part of the SQL.
const MEASURES = `count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units, ${REVENUE} AS revenue`;
const SUMMARIES: Record<z.infer<typeof GroupBy>, string> = {
  month: `SELECT to_char(o.order_date, 'YYYY-MM') AS month, ${MEASURES}
    ${LINES_BETWEEN} GROUP BY 1 ORDER BY 1 DESC LIMIT $4`,
  product: `SELECT p.name AS product, ${MEASURES}
    ${LINES_BETWEEN} GROUP BY p.product_id, p.name ORDER BY revenue DESC, product LIMIT $4`,
  // Grouped by the customer's key, with the name looked up in the same company.
  customer: `SELECT (SELECT c.name FROM customers c WHERE c.org_id = $1 AND c.customer_id = o.customer_id) AS customer,
      ${MEASURES}
    ${LINES_BETWEEN} GROUP BY o.customer_id ORDER BY revenue DESC, customer LIMIT $4`,
};
// Overall figures, with the number of groups each choice of group_by would have.
const TOTALS = `SELECT ${MEASURES}, count(DISTINCT to_char(o.order_date, 'YYYY-MM'))::int AS month,
    count(DISTINCT p.product_id)::int AS product, count(DISTINCT o.customer_id)::int AS customer
  ${LINES_BETWEEN}`;

const Row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
type Totals = Record<"orders" | "units" | "revenue" | "month" | "product" | "customer", number | null>;

export function registerSummaryTool(server: McpServer, tenant: TenantContext, who: Identity): void {
  server.registerTool(
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Total your company's orders, units and revenue (PKR), grouped by month (newest first), product or customer (highest revenue first), optionally between two dates. The totals cover every matching order, even when not all groups are returned.",
      inputSchema: z.object({
        group_by: GroupBy,
        from: optionalDate.describe("First order date to include, YYYY-MM-DD"),
        to: optionalDate.describe("Last order date to include, YYYY-MM-DD"),
        limit: z.number().int().min(1).max(50).default(12).describe("Most groups to return"),
      }),
      outputSchema: z.object({
        group_by: GroupBy,
        rows: z.array(Row),
        totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }),
        groups: z.number().describe("How many groups there are in all"),
        truncated: z.boolean(),
        currency: z.literal("PKR"),
      }),
      annotations: READ_ONLY,
    },
    async ({ group_by, from, to, limit }) => {
      const found = await withDatabase(tenant, async (query) => {
        const params = [who.orgId, from || null, to || null];
        const rows = await query<z.infer<typeof Row>>(SUMMARIES[group_by], [...params, limit]);
        const [all] = await query<Totals>(TOTALS, params);
        return { rows, all: all! };
      });
      if (!found) return failed(UNAVAILABLE);
      const totals = {
        orders: found.all.orders ?? 0,
        units: found.all.units ?? 0,
        revenue: found.all.revenue ?? 0,
      };
      const groups = found.all[group_by] ?? 0;
      const truncated = groups > found.rows.length;
      const heading = `Sales by ${group_by}, amounts in PKR. All matching sales: ${totals.orders} orders, ${totals.units} units, revenue ${totals.revenue}.`;
      const more = truncated ? [`Showing ${found.rows.length} of ${groups} groups.`] : [];
      return {
        content: [text(heading, ...rowLines(found.rows), ...more)],
        structuredContent: { group_by, rows: found.rows, totals, groups, truncated, currency: "PKR" as const },
      };
    },
  );
}
