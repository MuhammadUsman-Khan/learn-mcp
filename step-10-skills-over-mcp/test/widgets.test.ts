// The screens: linked to their tools, readable as resources, safe with hostile
// text, and never a way into another company.
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import { SCREENS } from "../src/widgets";
import { OrdersView } from "../widgets/orders-table/view";
import { ChartView } from "../widgets/sales-chart/view";
import { seed, sql } from "./database";
import { Browser, callTool, mcpRequest, mockClientMetadata, rpc, type Tokens } from "./helpers";

// Acme (Karachi data): alice (admin), amir (member). Beta (Lahore data): bilal.
let alice: Browser, amir: Browser;
let acme: string, beta: string;
let aliceT: Tokens, amirT: Tokens, bilalT: Tokens;

beforeAll(async () => {
  mockClientMetadata();
  alice = await new Browser("alice").signUp();
  amir = await new Browser("amir").signUp();
  const bilal = await new Browser("bilal").signUp();
  acme = await alice.createCompany("Acme");
  beta = await bilal.createCompany("Beta");
  await amir.addTo(alice, acme);
  await seed("demo-karachi", acme);
  await seed("demo-lahore", beta);
  aliceT = await alice.connect(acme);
  amirT = await amir.connect(acme);
  bilalT = await bilal.connect(beta);
});

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;
const options = async (who: Tokens, kind: string, extra: Record<string, unknown> = {}) =>
  (await call(who, "list_order_options", { kind, ...extra })).structuredContent.options as { value: string }[];
const ordersOf = async (org: string) =>
  (await sql("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org]))[0]!.n;

describe("screens", () => {
  it("links each screen to its tool", async () => {
    const tools = (await rpc(aliceT, "tools/list")).result.tools;
    const meta = (name: string) => tools.find((t: any) => t.name === name)._meta?.ui;
    expect(meta("list_orders").resourceUri).toBe(SCREENS.ordersTable.uri);
    expect(meta("get_sales_summary").resourceUri).toBe(SCREENS.salesChart.uri);
    expect(meta("open_order_form").resourceUri).toBe(SCREENS.orderForm.uri);
    expect(meta("list_order_options").visibility).toEqual(["app"]);
    // A screen on the write tool would appear only after the order was saved.
    expect(meta("create_order")).toBeUndefined();
  });

  it("serves each screen as a self-contained page", async () => {
    const listed = (await rpc(aliceT, "resources/list")).result.resources.map((r: any) => r.uri);
    for (const { uri } of Object.values(SCREENS)) {
      expect(listed).toContain(uri);
      const [content] = (await rpc(aliceT, "resources/read", { uri }, uri)).result.contents;
      expect(content.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(content.text).toContain('<div id="root">');
      // Nothing to fetch: the script and styles are inside the page.
      expect(content.text).not.toMatch(/<script[^>]*\ssrc="|<link[^>]*\shref="/);
      expect(content._meta.ui.csp).toBeUndefined();
    }
  });

  it("shows HTML in a name as text", () => {
    const name = "<img src=x onerror=alert(1)>";
    const table = renderToStaticMarkup(
      createElement(OrdersView, {
        orders: [{ order_no: "A", order_date: "2026-01-01", customer: name, customer_email: "a@b.example", total: 1, items: [] }],
      }),
    );
    const chart = renderToStaticMarkup(
      createElement(ChartView, {
        data: {
          group_by: "customer",
          rows: [{ customer: name, orders: 1, units: 1, revenue: 1 }],
          totals: { orders: 1, units: 1, revenue: 1 },
          groups: 1,
          truncated: false,
          currency: "PKR",
        },
      }),
    );
    for (const html of [table, chart]) {
      expect(html).not.toContain("<img");
      expect(html).toContain("&lt;img");
    }
  });
});

describe("tools the screens call stay in the caller's company", () => {
  it("suggests only the company's own customers and products", async () => {
    for (const kind of ["customer", "product"]) {
      const a = (await options(aliceT, kind)).map((o) => o.value);
      const b = (await options(bilalT, kind, { orgId: acme, org_id: acme })).map((o) => o.value);
      expect(a.length).toBeGreaterThan(0);
      expect(b.length).toBeGreaterThan(0);
      expect(b.filter((v) => a.includes(v))).toEqual([]);
      // Searching for the other company's exact record finds nothing.
      expect(await options(bilalT, kind, { search: a[0] })).toEqual([]);
    }
    expect(await options(aliceT, "customer", { search: "%" })).toEqual([]);
  });

  it("saves no order for another company's customer or product", async () => {
    const theirs = (await options(aliceT, "customer"))[0]!.value;
    const [mine] = await options(bilalT, "customer");
    const [theirProduct] = await options(aliceT, "product");
    const before = [await ordersOf(acme), await ordersOf(beta)];
    for (const customer of [theirs, mine!.value]) {
      const reply = await call(bilalT, "create_order", {
        customer,
        items: [{ product: theirProduct!.value, quantity: 1 }],
      });
      expect(reply.content[0].text).toContain("Nothing was saved");
    }
    // The form's prefill is only what the caller sent: nothing is looked up.
    const form = await call(bilalT, "open_order_form", { customer: theirs, orgId: acme });
    expect(form.structuredContent).toMatchObject({ customer: theirs, items: [] });
    expect([await ordersOf(acme), await ordersOf(beta)]).toEqual(before);
  });

  it("refuses a removed member's next call from a screen", async () => {
    expect((await options(amirT, "customer")).length).toBeGreaterThan(0);
    const removed = await alice.post("/api/auth/organization/remove-member", {
      organizationId: acme,
      memberIdOrEmail: amir.email,
    });
    expect(removed.status).toBe(200);
    for (const name of ["list_order_options", "list_orders", "create_order", "open_order_form"]) {
      const response = await mcpRequest(amirT.access_token, "tools/call", { name, arguments: {} }, name);
      expect(response.status).toBe(401);
    }
  });
});
