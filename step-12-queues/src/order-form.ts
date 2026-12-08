// The two tools behind the order form. Saving stays with create_order.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "./identity";
import { failed, READ_ONLY, text, UNAVAILABLE, withDatabase } from "./reply";
import { OrderFormStart, OrderOptions } from "./shapes";
import type { Tenant } from "./tenant/context";
import { SCREENS } from "./widgets";

const name = z.string().trim().max(120);
const MOST = 50;

// Fixed statements. strpos takes the search as plain text, so % and _ mean nothing.
const OPTIONS = {
  customer: `SELECT email AS value, name AS label FROM customers
    WHERE org_id = $1 AND (strpos(lower(name), lower($2)) > 0 OR strpos(lower(email), lower($2)) > 0)
    ORDER BY name, email LIMIT $3`,
  product: `SELECT name AS value, 'PKR ' || list_price AS label FROM products
    WHERE org_id = $1 AND strpos(lower(name), lower($2)) > 0
    ORDER BY name LIMIT $3`,
};

export function registerOrderFormTools(server: McpServer, tenant: Tenant, who: Identity): void {
  registerAppTool(
    server,
    "open_order_form",
    {
      title: "Open the order form",
      description:
        "Show a form screen in which the user fills in and saves a new order themselves. Use when the user wants to enter, add or fill in an order, or asks for the order form. Pass any customer or items they already mentioned to prefill it. It saves nothing. If the user has already given every detail and asks you to record the order, use create_order instead.",
      inputSchema: z.object({
        customer: name.optional().describe("Customer name or email to prefill"),
        items: z
          .array(z.object({ product: name, quantity: z.number().int().min(1).max(10_000) }))
          .max(20)
          .optional()
          .describe("Items to prefill"),
      }),
      outputSchema: OrderFormStart,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: SCREENS.orderForm.uri } },
    },
    async ({ customer, items }) => {
      const today = new Date().toISOString().slice(0, 10);
      return {
        content: [
          text(
            "Order form opened. Nothing is saved until the user submits it, so do not call create_order for this order.",
            "If no form is visible, this app shows no screens: ask the user for the customer, products and quantities, confirm them, then use create_order.",
          ),
        ],
        structuredContent: { today, customer: customer ?? "", items: items ?? [] },
      };
    },
  );

  registerAppTool(
    server,
    "list_order_options",
    {
      title: "Search customers and products",
      description:
        "Used by the order form to suggest your company's customers or products whose name contains the search text.",
      inputSchema: z.object({ kind: z.enum(["customer", "product"]), search: name.default("") }),
      outputSchema: OrderOptions,
      annotations: READ_ONLY,
      // Only the screen needs it. The host enforces this; it is not a security
      // boundary, so the company still comes from the token as everywhere else.
      _meta: { ui: { visibility: ["app"] } },
    },
    async ({ kind, search }) => {
      const rows = await withDatabase(tenant, (query) =>
        query<{ value: string; label: string }>(OPTIONS[kind], [who.orgId, search, MOST + 1]),
      );
      if (!rows) return failed(UNAVAILABLE);
      const options = rows.slice(0, MOST);
      return {
        content: [text(`${options.length} ${kind}(s):`, ...options.map((o) => `- ${o.value} (${o.label})`))],
        structuredContent: { kind, options, truncated: rows.length > MOST },
      };
    },
  );
}
