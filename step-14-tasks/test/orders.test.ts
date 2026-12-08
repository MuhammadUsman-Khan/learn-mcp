// list_orders, get_sales_summary and create_order, through the real Worker.
import { beforeAll, describe, expect, it } from "vitest";
import { seed, sql } from "./database";
import { Browser, callTool, mockClientMetadata, type Tokens } from "./helpers";

let me: Tokens;
let userId: string;
let org: string;

beforeAll(async () => {
  mockClientMetadata();
  const rep = await new Browser("clerk").signUp();
  userId = rep.userId;
  org = (await rep.companies())[0]!.id;
  await seed("demo-karachi", org);
  me = await rep.connect();
});

const call = async (name: string, args: Record<string, unknown> = {}) => (await callTool(me, name, args)).result;
const list = async (args: Record<string, unknown> = {}) => (await call("list_orders", args)).structuredContent;
const stored = async () =>
  (
    await sql(
      `SELECT (SELECT count(*) FROM orders WHERE org_id = $1)::int AS orders,
              (SELECT count(*) FROM order_items WHERE org_id = $1)::int AS items`,
      [org],
    )
  )[0];

async function everyOrder(args: Record<string, unknown> = {}) {
  const orders: any[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ ...args, cursor });
    orders.push(...page.orders);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return orders;
}

describe("list_orders", () => {
  it("pages through every order once, newest first, even on shared dates", async () => {
    const expected = await sql(
      "SELECT order_no FROM orders WHERE org_id = $1 ORDER BY order_date DESC, order_id DESC",
      [org],
    );
    const got = await everyOrder({ limit: 7 });
    expect(got.map((o) => o.order_no)).toEqual(expected.map((r) => r.order_no));
    const first = await list();
    expect(first.orders).toHaveLength(10);
    expect(first.nextCursor).toBeTruthy();
    expect((await call("list_orders")).content[0].text).toContain(first.nextCursor);
  });

  it("filters by date, customer and product", async () => {
    const november = await everyOrder({ from: "2026-11-01", to: "2026-11-30" });
    expect(november.length).toBeGreaterThan(0);
    expect(november.every((o) => o.order_date.startsWith("2026-11"))).toBe(true);
    const alnoor = await everyOrder({ customer: "ORDERS@alnoor.example" });
    expect(alnoor.every((o) => o.customer === "Al-Noor Traders")).toBe(true);
    expect(await everyOrder({ customer: "al-noor traders" })).toEqual(alnoor);
    const rice = await everyOrder({ product: "Basmati Rice 25 kg" });
    expect(rice.length).toBeGreaterThan(0);
    expect(rice.every((o) => o.items.some((i: any) => i.product === "Basmati Rice 25 kg"))).toBe(true);
    expect(new Set(rice.map((o) => o.order_no)).size).toBe(rice.length);
  });

  it("refuses a bad cursor, date or page size", async () => {
    expect((await call("list_orders", { cursor: "nonsense" })).content[0].text).toContain("cursor is not valid");
    for (const args of [{ limit: 26 }, { from: "2026-02-30" }]) {
      const reply = await callTool(me, "list_orders", args);
      expect(reply.error ?? reply.result.isError, JSON.stringify(args)).toBeTruthy();
    }
  });
});

describe("get_sales_summary", () => {
  it("totals the same figures however they are grouped", async () => {
    const [truth] = await sql(
      "SELECT round(sum(quantity * unit_price), 2)::float8 AS revenue, sum(quantity)::int AS units FROM order_items WHERE org_id = $1",
      [org],
    );
    for (const group_by of ["month", "product", "customer"]) {
      const summary = (await call("get_sales_summary", { group_by, limit: 50 })).structuredContent;
      expect(summary.truncated, group_by).toBe(false);
      expect(summary.rows, group_by).toHaveLength(summary.groups);
      expect(summary.totals, group_by).toMatchObject(truth);
      expect(summary.rows.reduce((n: number, r: any) => n + r.revenue, 0), group_by).toBe(truth.revenue);
    }
  });

  it("says when groups were left out, and handles an empty range", async () => {
    const top = (await call("get_sales_summary", { group_by: "product", limit: 1 })).structuredContent;
    expect(top.rows).toHaveLength(1);
    expect(top.truncated).toBe(true);
    const none = (await call("get_sales_summary", { group_by: "month", from: "2020-01-01", to: "2020-01-31" }))
      .structuredContent;
    expect(none).toMatchObject({ rows: [], totals: { orders: 0, units: 0, revenue: 0 } });
  });
});

describe("create_order", () => {
  const rice = { product: "Basmati Rice 25 kg", quantity: 2 };

  it("saves the order and its items at today's list price, recording who did it", async () => {
    const result = await call("create_order", {
      customer: "orders@alnoor.example",
      items: [rice, { product: "white sugar 50 kg", quantity: 1 }],
    });
    expect(result.isError).toBeFalsy();
    const { order } = result.structuredContent;
    expect(order.order_no).toBe("NEW-00001");
    expect(order.items[0]).toEqual({ product: "Basmati Rice 25 kg", quantity: 2, unit_price: 7800 });
    const rows = await sql(
      `SELECT o.created_by, i.unit_price = p.list_price AS listed FROM orders o
       JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
       JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE o.org_id = $1 AND o.order_no = 'NEW-00001'`,
      [org],
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.created_by === userId && r.listed)).toBe(true);
    const newest = (await list({ limit: 1 })).orders[0];
    expect(newest.order_no).toBe(order.order_no);
    expect(newest.total).toBe(order.total);
  });

  it("numbers simultaneous orders one by one", async () => {
    const replies = await Promise.all(
      [1, 2, 3].map(() => call("create_order", { customer: "Al-Noor Traders", items: [rice] })),
    );
    expect(replies.map((r) => r.structuredContent.order.order_no).sort()).toEqual([
      "NEW-00002",
      "NEW-00003",
      "NEW-00004",
    ]);
  });

  it("saves nothing when any line is wrong", async () => {
    const before = await stored();
    const bad = await call("create_order", {
      customer: "Al-Noor Traders",
      items: [rice, { product: "No Such Thing", quantity: 1 }],
    });
    expect(bad.isError).toBe(true);
    expect(bad.content[0].text).toContain("item 2 not found");
    expect(bad.content[0].text).toContain("Nothing was saved");
    expect(await stored()).toEqual(before);
  });

  it("rejects bad input without writing", async () => {
    const before = await stored();
    for (const args of [
      { customer: "Al-Noor Traders", items: [] },
      { customer: "Al-Noor Traders", items: [{ ...rice, quantity: 0 }] },
      { customer: "Al-Noor Traders", items: [{ ...rice, quantity: 1.5 }] },
      { customer: "Al-Noor Traders", items: [rice, rice] },
      { customer: "Al-Noor Traders", items: [rice], order_date: "2099-01-01" },
      { customer: "Nobody At All", items: [rice] },
    ]) {
      const reply = await callTool(me, "create_order", args);
      expect(reply.error ?? reply.result.isError, JSON.stringify(args)).toBeTruthy();
    }
    expect(await stored()).toEqual(before);
  });
});
