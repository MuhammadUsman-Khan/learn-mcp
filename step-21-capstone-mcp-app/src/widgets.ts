// The screens, served as ui:// resources. Each is one static HTML file with
// its script and styles inside. It holds no company data: data reaches it only
// through tool results, which are scoped to the token's company.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by `npm run build:widgets`.
import { DASHBOARD, MY_PLAN, PO_CARD, REORDER_FORM, STOCK_TABLE } from "./generated/widgets";

// Hosts may cache a screen by its URI: raise the number after a breaking change.
export const SCREENS = {
  stockTable: { uri: "ui://stockroom-inventory/stock-table-v1.html", name: "Stock table", html: STOCK_TABLE },
  reorderForm: { uri: "ui://stockroom-inventory/reorder-form-v1.html", name: "Reorder form", html: REORDER_FORM },
  poCard: { uri: "ui://stockroom-inventory/po-card-v1.html", name: "Purchase order card", html: PO_CARD },
  dashboard: { uri: "ui://stockroom-inventory/dashboard-v1.html", name: "Inventory dashboard", html: DASHBOARD },
  myPlan: { uri: "ui://stockroom-inventory/my-plan-v1.html", name: "Plan and usage", html: MY_PLAN },
};

export function registerWidgets(server: McpServer): void {
  for (const { uri, name, html } of Object.values(SCREENS)) {
    registerAppResource(server, name, uri, { description: `${name} screen` }, async () => ({
      // No csp entry: the sandbox then allows the page no network at all.
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui: { prefersBorder: true } } }],
    }));
  }
}
