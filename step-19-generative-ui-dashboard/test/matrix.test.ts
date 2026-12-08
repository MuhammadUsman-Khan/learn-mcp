// The data matrix (book lesson 19.12): act as one company against every tool and
// find nothing of the other's. It runs twice: normally, and with row-level
// security bypassed (npm run test:queries), where only the queries' own org_id
// filters protect the data.
import { beforeAll, describe, expect, it } from "vitest";
import { seed, sql } from "./database";
import { Browser, callTool, mockClientMetadata, type Tokens } from "./helpers";

let a: Tokens, b: Tokens;
let orgA: string, orgB: string;

// A customer and a product that only company B has, in words no one else uses.
const SECRET = { customer: "Zeta Hidden Stores", email: "zeta@hidden.example", product: "Zeta Secret Syrup" };

beforeAll(async () => {
  mockClientMetadata();
  const first = await new Browser("matrix-a").signUp();
  const second = await new Browser("matrix-b").signUp();
  orgA = (await first.companies())[0]!.id;
  orgB = (await second.companies())[0]!.id;
  // The same sample data in both, so the same ids exist twice: a join that
  // forgets org_id doubles the figures.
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
  a = await first.connect();
  b = await second.connect();
  const made = await callTool(b, "create_order", {
    customer: SECRET.email,
    items: [{ product: SECRET.product, quantity: 7 }],
  });
  expect(made.result.isError).toBeFalsy();
});

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;

// Every tool that returns rows, asked as widely as it can be.
const reads: [string, Record<string, unknown>][] = [
  ["list_orders", { limit: 25 }],
  ["get_sales_summary", { group_by: "month", limit: 50 }],
  ["get_sales_summary", { group_by: "product", limit: 50 }],
  ["get_sales_summary", { group_by: "customer", limit: 50 }],
  ["answer_business_question", { question: "best_customers", limit: 50 }],
  ["answer_business_question", { question: "top_products", limit: 50 }],
  ["answer_business_question", { question: "revenue_by_city", limit: 50 }],
  ["compare_designs", { question: "customer_cities" }],
  ["compare_designs", { question: "product_sales" }],
  ["compare_designs", { question: "total_revenue" }],
  ["show_dashboard", { parts: [{ type: "chart", group_by: "customer", limit: 24 }, { type: "table", limit: 15 }] }],
  ["show_dashboard", { parts: [{ type: "chart", group_by: "product", limit: 24 }, { type: "forecast" }] }],
];

describe("every tool, as company A", () => {
  it("shows B's own secrets to B (so the next test can fail)", async () => {
    expect(JSON.stringify(await call(b, "list_orders", { limit: 25 }))).toContain(SECRET.customer);
    expect(JSON.stringify(await call(b, "get_sales_summary", { group_by: "product", limit: 50 }))).toContain(
      SECRET.product,
    );
  });

  it.each(reads)("%s %j shows none of B's rows", async (name, args) => {
    const result = await call(a, name, args);
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result)).not.toMatch(/Zeta|zeta@/);
  });

  it("totals only A's rows", async () => {
    const [truth] = await sql(
      `SELECT count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units,
         round(sum(quantity * unit_price), 2)::float8 AS revenue FROM order_items WHERE org_id = $1`,
      [orgA],
    );
    expect((await call(a, "get_sales_summary", { group_by: "month" })).structuredContent.totals).toEqual(truth);
    const screen = await call(a, "show_dashboard", { parts: [{ type: "kpi", metrics: ["orders", "units", "revenue"] }] });
    const cards = screen.structuredContent.parts[0].cards;
    expect(Object.fromEntries(cards.map((c: any) => [c.metric, c.value]))).toEqual(truth);
    const monthly = await call(a, "answer_business_question", { question: "monthly_revenue", limit: 50 });
    expect(monthly.structuredContent.rows.reduce((n: number, r: any) => n + r.revenue, 0)).toBe(truth.revenue);
    const total = await call(a, "compare_designs", { question: "total_revenue" });
    expect(total.structuredContent.normalized[0].revenue).toBe(truth.revenue);
  });

  it("filters by B's names exactly as by names that do not exist", async () => {
    for (const [theirs, madeUp] of [
      [{ customer: SECRET.email }, { customer: "no-one@nowhere.example" }],
      [{ customer: SECRET.customer }, { customer: "No Such Customer" }],
      [{ product: SECRET.product }, { product: "No Such Product" }],
    ]) {
      expect(await call(a, "list_orders", theirs)).toEqual(await call(a, "list_orders", madeUp));
    }
  });

  it("cannot order for B's customer or product, with the same answer as for a missing one", async () => {
    // These two companies only: other test files write at the same time.
    const count = () => sql("SELECT count(*)::int AS n FROM orders WHERE org_id = ANY($1)", [[orgA, orgB]]);
    const before = await count();
    const item = { product: "Basmati Rice 25 kg", quantity: 1 };
    const customer = (name: string) => call(a, "create_order", { customer: name, items: [item] });
    expect(await customer(SECRET.email)).toEqual(await customer("no-one@nowhere.example"));
    const product = (name: string) =>
      call(a, "create_order", { customer: "Al-Noor Traders", items: [{ product: name, quantity: 1 }] });
    expect(await product(SECRET.product)).toEqual(await product("No Such Product"));
    expect((await product(SECRET.product)).isError).toBe(true);
    expect(await count()).toEqual(before);
  });

  it("numbers A's orders without regard to B's", async () => {
    const made = await call(a, "create_order", {
      customer: "Al-Noor Traders",
      items: [{ product: "Basmati Rice 25 kg", quantity: 1 }],
    });
    expect(made.structuredContent.order.order_no).toBe("NEW-00001");
  });

  it("keeps each company's answer apart when the calls alternate", async () => {
    for (let round = 0; round < 3; round++) {
      expect(JSON.stringify(await call(b, "list_orders", { limit: 1 }))).toContain("Zeta");
      expect(JSON.stringify(await call(a, "list_orders", { limit: 25 }))).not.toContain("Zeta");
    }
  });
});
