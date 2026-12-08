// get_sales_summary: totals computed in the database, so the model never has to
// page through orders and add them up. The query pieces are the ones behind
// answer_business_question.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Query } from "./db";
import type { Identity } from "./identity";
import { optionalDate } from "./orders";
import { LINES_BETWEEN, REVENUE } from "./questions";
import { failed, READ_ONLY, rowLines, text, UNAVAILABLE, withDatabase } from "./reply";
import { GroupBy, SalesSummary, SummaryRow } from "./shapes";
import type { Tenant } from "./tenant/context";
import { SCREENS } from "./widgets";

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

type Totals = Record<"orders" | "units" | "revenue" | "month" | "product" | "customer", number | null>;

export async function readSummary(
  query: Query,
  orgId: string,
  group_by: z.infer<typeof GroupBy>,
  from: string | null,
  to: string | null,
  limit: number,
): Promise<SalesSummary> {
  const params = [orgId, from, to];
  const rows = await query<z.infer<typeof SummaryRow>>(SUMMARIES[group_by], [...params, limit]);
  const [all] = await query<Totals>(TOTALS, params);
  const totals = { orders: all!.orders ?? 0, units: all!.units ?? 0, revenue: all!.revenue ?? 0 };
  const groups = all![group_by] ?? 0;
  return { group_by, rows, totals, groups, truncated: groups > rows.length, currency: "PKR" };
}

export function registerSummaryTool(server: McpServer, tenant: Tenant, who: Identity): void {
  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Summarize sales",
      description:
        "Show totals, trends and rankings as a bar chart screen. Use when the user asks for a chart or graph, how sales are going, or the top products or customers. Totals your company's orders, units and revenue (PKR), grouped by month (newest first), product or customer (highest revenue first), optionally between two dates. The totals cover every matching order, even when not all groups are returned. This is one chart: for headline numbers, a forecast or several views together use show_dashboard.",
      inputSchema: z.object({
        group_by: GroupBy,
        from: optionalDate.describe("First order date to include, YYYY-MM-DD"),
        to: optionalDate.describe("Last order date to include, YYYY-MM-DD"),
        limit: z.number().int().min(1).max(50).default(12).describe("Most groups to return"),
      }),
      outputSchema: SalesSummary,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: SCREENS.salesChart.uri } },
    },
    async ({ group_by, from, to, limit }) => {
      const found = await withDatabase(tenant, (query) =>
        readSummary(query, who.orgId, group_by, from || null, to || null, limit),
      );
      if (!found) return failed(UNAVAILABLE);
      const { rows, totals, groups, truncated } = found;
      const heading = `Sales by ${group_by}, amounts in PKR. All matching sales: ${totals.orders} orders, ${totals.units} units, revenue ${totals.revenue}.`;
      const more = truncated ? [`Showing ${rows.length} of ${groups} groups.`] : [];
      return {
        content: [text(heading, ...rowLines(rows), ...more)],
        structuredContent: found,
      };
    },
  );
}
