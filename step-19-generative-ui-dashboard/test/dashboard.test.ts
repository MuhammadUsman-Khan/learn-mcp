// show_dashboard: only approved parts and fields get in, the server fills in the
// figures, and every part stays inside the caller's company and user.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it } from "vitest";
import cases from "../evals/dashboard.json";
import { DashboardInput } from "../src/dashboard";
import { forecast } from "../src/forecast";
import { previousOf, rangeFor } from "../src/period";
import { Dashboard } from "../src/shapes";
import { DashboardView } from "../widgets/dashboard/view";
import { seed, sql } from "./database";
import { Browser, callTool, mockClientMetadata, type Tokens } from "./helpers";

let a: Tokens, b: Tokens, member: Tokens;
let orgA: string, orgB: string;
const SECRET = { customer: "Zeta Hidden Stores", email: "zeta@hidden.example", product: "Zeta Secret Syrup" };

beforeAll(async () => {
  mockClientMetadata();
  const first = await new Browser("dash-a").signUp();
  const second = await new Browser("dash-b").signUp();
  const third = await new Browser("dash-member").signUp();
  orgA = await first.createCompany("Dash A");
  orgB = await second.createCompany("Dash B");
  await third.addTo(first, orgA);
  await seed("demo-karachi", orgA);
  await seed("demo-karachi", orgB);
  await sql("INSERT INTO customers (org_id, customer_id, email, name, city) VALUES ($1, 900001, $2, $3, 'Quetta')", [
    orgB,
    SECRET.email,
    SECRET.customer,
  ]);
  await sql(
    `INSERT INTO products (org_id, product_id, category_id, name, list_price)
     SELECT $1, 900001, min(category_id), $2, 5 FROM categories WHERE org_id = $1`,
    [orgB, SECRET.product],
  );
  a = await first.connect(orgA);
  b = await second.connect(orgB);
  member = await third.connect(orgA);
  const item = { product: SECRET.product, quantity: 7 };
  expect((await callTool(b, "create_order", { customer: SECRET.email, items: [item] })).result.isError).toBeFalsy();
  expect((await callTool(b, "add_to_draft", { customer: SECRET.email, ...item })).result.isError).toBeFalsy();
});

const show = async (who: Tokens, parts: unknown[], extra: Record<string, unknown> = {}) =>
  (await callTool(who, "show_dashboard", { parts, ...extra })) as any;
const partsOf = async (who: Tokens, parts: unknown[]) => {
  const { result } = await show(who, parts);
  expect(result.isError).toBeFalsy();
  return Dashboard.parse(result.structuredContent).parts as any[];
};

const EVERY = [
  { type: "kpi", metrics: ["revenue", "orders", "units", "average_order_value"] },
  { type: "chart", group_by: "customer", limit: 24 },
  { type: "chart", group_by: "product", limit: 24 },
  { type: "table", limit: 15 },
  { type: "draft" },
  { type: "report" },
];

describe("the server refuses anything that is not an approved part or field", () => {
  it.each([
    ["an unknown part", { parts: [{ type: "html", html: "<b>x</b>" }] }],
    ["a figure supplied by the model", { parts: [{ type: "kpi", value: 5 }] }],
    ["a company on a part", { parts: [{ type: "table", org_id: "x" }] }],
    ["a company on the screen", { parts: [{ type: "draft" }], orgId: "x" }],
    ["an unknown field inside a form item", { parts: [{ type: "order_form", items: [{ product: "p", quantity: 1, price: 1 }] }] }],
    ["an unknown metric", { parts: [{ type: "kpi", metrics: ["profit"] }] }],
    ["too many parts", { parts: Array(7).fill({ type: "draft" }) }],
    ["no parts", { parts: [] }],
  ])("%s", async (_, input) => {
    expect(DashboardInput.safeParse(input).success).toBe(false);
    const reply = await callTool(a, "show_dashboard", input as Record<string, unknown>);
    expect(reply.error ?? reply.result.isError).toBeTruthy();
    expect(reply.result?.structuredContent).toBeUndefined();
  });

  it("refuses dates that do not fit the period", async () => {
    for (const part of [
      { type: "kpi", period: "last_month", from: "2026-01-01" },
      { type: "chart", group_by: "month", period: "custom" },
      { type: "table", period: "custom", from: "2026-02-01", to: "2026-01-01" },
    ]) {
      expect((await show(a, [part])).result.isError).toBe(true);
    }
  });
});

describe("the server fills in the figures", () => {
  it("totals what is stored, and compares with the period before", async () => {
    const range = { period: "custom", from: "2026-03-01", to: "2026-03-31" };
    const [kpi] = await partsOf(a, [{ type: "kpi", metrics: ["revenue"], ...range }]);
    const total = async (from: string, to: string) =>
      (
        await sql(
          `SELECT coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS n FROM orders o
           JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
           WHERE o.org_id = $1 AND o.order_date BETWEEN $2 AND $3`,
          [orgA, from, to],
        )
      )[0].n;
    expect(kpi.cards).toEqual([
      {
        metric: "revenue",
        value: await total("2026-03-01", "2026-03-31"),
        previous: await total(kpi.previousFrom, kpi.previousTo),
      },
    ]);
  });

  it("keeps the parts in the order asked for, from each store", async () => {
    const asked = ["forecast", "draft", "import_status", "report", "order_form", "kpi"];
    const parts = await partsOf(a, asked.map((type) => ({ type })));
    expect(parts.map((p) => p.type)).toEqual(asked);
    expect(parts[2].latest).toBeNull();
  });
});

describe("every part stays in the caller's company and user", () => {
  it("shows B its own secrets (so the next test can fail)", async () => {
    expect(JSON.stringify((await show(b, EVERY)).result)).toContain(SECRET.customer);
    expect((await partsOf(b, [{ type: "draft" }]))[0].draft.customer).toBe(SECRET.email);
  });

  it("shows A none of them, by any part or filter", async () => {
    expect(JSON.stringify((await show(a, EVERY)).result)).not.toMatch(/Zeta|zeta@/);
    for (const filter of [{ customer: SECRET.email }, { product: SECRET.product }]) {
      expect((await partsOf(a, [{ type: "table", ...filter }]))[0].orders).toEqual([]);
    }
  });

  it("shows a member neither an admin's import, report nor draft", async () => {
    const [admin] = await sql("SELECT user_id FROM audit_log WHERE org_id = $1 LIMIT 1", [orgA]);
    await sql("INSERT INTO imports (org_id, import_id, user_id, total) VALUES ($1, gen_random_uuid(), $2, 3)", [
      orgA,
      admin.user_id,
    ]);
    await sql("INSERT INTO reports (org_id, report_id, user_id, year, start_month, month_count) VALUES ($1, gen_random_uuid(), $2, 2025, 1, 12)", [
      orgA,
      admin.user_id,
    ]);
    const wanted = [{ type: "import_status" }, { type: "report" }, { type: "draft" }];
    const [imports, report, draft] = await partsOf(member, wanted);
    expect([imports.latest, report.latest, draft.draft.state]).toEqual([null, null, "empty"]);
    expect((await partsOf(a, wanted))[0].latest.totalRows).toBe(3);
    // B sees nothing of A's either.
    const theirs = await partsOf(b, wanted);
    expect([theirs[0].latest, theirs[1].latest]).toEqual([null, null]);
  });
});

describe("periods and forecast", () => {
  it("works out calendar periods", () => {
    expect(rangeFor("last_quarter", "2026-12-08")).toEqual({ from: "2026-07-01", to: "2026-09-30" });
    expect(rangeFor("last_quarter", "2026-02-10")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(rangeFor("this_month", "2026-12-08")).toEqual({ from: "2026-12-01", to: "2026-12-08" });
    expect(previousOf("this_month", rangeFor("this_month", "2026-12-08"))).toEqual({ from: "2026-11-01", to: "2026-11-08" });
    expect(previousOf("last_month", rangeFor("last_month", "2026-03-05"))).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(previousOf("custom", { from: "2026-03-11", to: "2026-03-20" })).toEqual({ from: "2026-03-01", to: "2026-03-10" });
  });

  it("continues a trend, and projects nothing from too little", () => {
    const sales = [100, 200, 300].map((revenue, i) => ({ month: `2026-${String(9 + i).padStart(2, "0")}`, revenue }));
    expect(forecast(sales, "2026-12-08", 2).projected).toEqual([
      { month: "2026-12", revenue: 400 },
      { month: "2027-01", revenue: 500 },
    ]);
    expect(forecast(sales.slice(1), "2026-12-08", 2).projected).toEqual([]);
  });
});

describe("the screen and the eval set", () => {
  it("shows HTML in a title or a name as text", () => {
    const bad = "<img src=x onerror=alert(1)>";
    const html = renderToStaticMarkup(
      createElement(DashboardView, {
        form: () => null,
        data: {
          title: bad,
          currency: "PKR",
          parts: [
            { type: "draft", draft: { customer: bad, items: [{ product: bad, quantity: 1 }], state: "open", expiresAt: null } },
          ],
        },
      }),
    );
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it("has 20 prompts whose tools and parts exist", () => {
    expect(cases).toHaveLength(20);
    for (const test of cases) {
      for (const type of test.parts ?? []) {
        const part = type === "chart" ? { type, group_by: "month" } : { type };
        expect(DashboardInput.safeParse({ parts: [part] }).success).toBe(true);
      }
    }
  });
});
