// The screens, served as ui:// resources. Each is one static HTML file with
// its script and styles inside. It holds no company data: data reaches it only
// through tool results, which are scoped to the token's company.
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
// Built by `npm run build:widgets`.
import { DASHBOARD, MY_PLAN, ORDER_FORM, ORDERS_TABLE, SALES_CHART, TASK_STATUS } from "./generated/widgets";

// Hosts may cache a screen by its URI: raise the number after a breaking change.
export const SCREENS = {
  myPlan: { uri: "ui://stockroom/my-plan-v1.html", name: "Plan and usage", html: MY_PLAN },
  dashboard: { uri: "ui://stockroom/dashboard-v1.html", name: "Dashboard", html: DASHBOARD },
  ordersTable: { uri: "ui://stockroom/orders-table-v1.html", name: "Orders table", html: ORDERS_TABLE },
  salesChart: { uri: "ui://stockroom/sales-chart-v1.html", name: "Sales chart", html: SALES_CHART },
  orderForm: { uri: "ui://stockroom/order-form-v1.html", name: "Order form", html: ORDER_FORM },
  taskStatus: { uri: "ui://stockroom/task-status-v1.html", name: "Report progress", html: TASK_STATUS },
};

export function registerWidgets(server: McpServer): void {
  for (const { uri, name, html } of Object.values(SCREENS)) {
    registerAppResource(server, name, uri, { description: `${name} screen` }, async () => ({
      // No csp entry: the sandbox then allows the page no network at all.
      contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui: { prefersBorder: true } } }],
    }));
  }
}
