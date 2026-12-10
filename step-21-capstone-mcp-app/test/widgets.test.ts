// The 5 MCP App screens: linked to their tools, served as self-contained HTML
// resources with no external network fetches, and escaping hostile HTML text.
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { SCREENS } from "../src/widgets";
import { DashboardView } from "../widgets/dashboard/view";
import { PlanView } from "../widgets/my-plan/view";
import { PoView } from "../widgets/po-card/view";
import { ReorderView } from "../widgets/reorder-form/view";
import { StockView } from "../widgets/stock-table/view";
import { makeCompany, rpc, type Company } from "./helpers";

let acme: Company;

beforeAll(async () => {
  acme = await makeCompany("wid-acme", "hardware");
});

describe("MCP App screens", () => {
  it("links each screen to its read-only tool and never to a write tool", async () => {
    const tools = (await rpc(acme.tokens, "tools/list")).result.tools as any[];
    const meta = (name: string) => tools.find((t) => t.name === name)?._meta?.ui;
    expect(meta("list_stock")?.resourceUri).toBe(SCREENS.stockTable.uri);
    expect(meta("open_reorder_form")?.resourceUri).toBe(SCREENS.reorderForm.uri);
    expect(meta("get_purchase_order")?.resourceUri).toBe(SCREENS.poCard.uri);
    expect(meta("show_inventory_dashboard")?.resourceUri).toBe(SCREENS.dashboard.uri);
    expect(meta("get_my_plan")?.resourceUri).toBe(SCREENS.myPlan.uri);
    expect(meta("create_purchase_order")).toBeUndefined();
    expect(meta("approve_purchase_order")).toBeUndefined();
    expect(meta("cancel_purchase_order")).toBeUndefined();
  });

  it("serves all 5 screens as self-contained pages with no external links or CSP allowlist", async () => {
    const listed = (await rpc(acme.tokens, "resources/list")).result.resources.map((r: any) => r.uri);
    for (const { uri } of Object.values(SCREENS)) {
      expect(listed).toContain(uri);
      const [content] = (await rpc(acme.tokens, "resources/read", { uri }, uri)).result.contents;
      expect(content.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(content.text).toContain('<div id="root">');
      expect(content.text).not.toMatch(/<script[^>]*\ssrc="|<link[^>]*\shref="/);
      expect(content._meta.ui.csp).toBeUndefined();
    }
  });

  it("renders all 5 views and escapes hostile HTML in product names, suppliers and notes", () => {
    const hostile = "<img src=x onerror=alert(1)>";
    const row = {
      sku: "HW-999", name: hostile, unit: "each", on_hand: 2, on_order: 0,
      reorder_point: 5, reorder_qty: 10, status: "low" as const, supplier: hostile, unit_cost: 12.5,
    };
    const order = {
      po_no: "PO-1099", supplier: hostile, status: "pending_approval" as const, note: hostile,
      total: 125, currency: "USD", created_at: "2026-12-09T00:00:00Z", approved_at: null, received_at: null,
      lines: [{ sku: "HW-999", name: hostile, quantity: 10, unit_cost: 12.5 }],
    };
    const suggestions = {
      currency: "USD",
      suggestions: [{
        supplier: hostile, lead_time_days: 5, total: 125,
        lines: [{ sku: "HW-999", name: hostile, on_hand: 2, on_order: 0, reorder_point: 5, quantity: 10, unit_cost: 12.5 }],
      }],
    };
    const dashboard = {
      title: "Inventory overview", currency: "USD",
      kpis: { products: 1, units_on_hand: 2, stock_value: 25, low_stock: 1, out_of_stock: 0, open_orders: 1, pending_approval: 1 },
      low_stock: [row],
      open_orders: [{ po_no: "PO-1099", supplier: hostile, status: "pending_approval" as const, total: 125, currency: "USD", line_count: 1, created_at: "2026-12-09T00:00:00Z", approved_at: null, received_at: null }],
    };
    const plan = {
      plan: "Free", used: 42, limit: 1000, left: 958, resetsOn: "2027-01-01",
      upgrade: { plan: "Pro", units: 20000, usdPerMonth: 29, url: "https://checkout.stripe.com/test" },
    };

    const htmls = [
      renderToStaticMarkup(createElement(StockView, { items: [row] })),
      renderToStaticMarkup(createElement(PoView, { order })),
      renderToStaticMarkup(createElement(ReorderView, { data: suggestions, place: async () => "ok" })),
      renderToStaticMarkup(createElement(DashboardView, { data: dashboard })),
    ];
    for (const html of htmls) {
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img");
    }
    const planHtml = renderToStaticMarkup(createElement(PlanView, { data: plan, open: () => {} }));
    expect(planHtml).toContain("Free plan");
    expect(planHtml).toContain("42 of 1000 units used");
    expect(planHtml).toContain("Upgrade on Stripe");
  });
});
