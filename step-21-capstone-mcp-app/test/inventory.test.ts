// The core tools, end to end through the Worker: real sign-in, real tokens, real Postgres.
import { beforeAll, describe, expect, it } from "vitest";
import { sql } from "./database";
import { addStaff, call, makeCompany, once, type Company } from "./helpers";
import type { Tokens } from "./helpers";

let acme: Company;
let staff: Tokens;

beforeAll(async () => {
  acme = await makeCompany("inv-acme");
  staff = (await addStaff(acme, "inv-staff")).tokens;
});

const skus = (reply: any) => reply.structuredContent.items.map((i: any) => i.sku);

describe("stock levels", () => {
  it("lists products with on hand, on order and a status", async () => {
    const reply = await call(staff, "list_stock", {});
    expect(reply.isError).toBeFalsy();
    expect(skus(reply)).toHaveLength(8);
    const drill = reply.structuredContent.items.find((i: any) => i.sku === "HW-004");
    expect(drill).toMatchObject({ on_hand: 0, on_order: 0, status: "out", supplier: "Punjab Tools Co", unit_cost: 64 });
    expect(reply.structuredContent.items.find((i: any) => i.sku === "HW-002").status).toBe("ok");
  });

  it("filters by status and searches by plain text", async () => {
    expect(skus(await call(staff, "list_stock", { status: "low" }))).toEqual(["HW-001", "HW-003", "HW-005", "HW-008"]);
    expect(skus(await call(staff, "list_stock", { status: "out" }))).toEqual(["HW-004"]);
    expect(skus(await call(staff, "list_stock", { status: "attention" }))).toHaveLength(5);
    expect(skus(await call(staff, "list_stock", { search: "paint" }))).toEqual(["HW-005", "HW-006"]);
    // % and _ are plain characters, not wildcards.
    expect(skus(await call(staff, "list_stock", { search: "%" }))).toEqual([]);
  });

  it("pages by SKU without repeating or skipping a product", async () => {
    const first = await call(staff, "list_stock", { limit: 3 });
    expect(skus(first)).toEqual(["HW-001", "HW-002", "HW-003"]);
    const second = await call(staff, "list_stock", { limit: 3, cursor: first.structuredContent.nextCursor });
    expect(skus(second)).toEqual(["HW-004", "HW-005", "HW-006"]);
    const last = await call(staff, "list_stock", { limit: 3, cursor: second.structuredContent.nextCursor });
    expect(skus(last)).toEqual(["HW-007", "HW-008"]);
    expect(last.structuredContent.nextCursor).toBeNull();
  });

  it("shows one product with its suppliers, preferred first, and its history", async () => {
    const reply = await call(staff, "get_product", { product: "hw-006" });
    expect(reply.structuredContent.product.on_hand).toBe(30);
    expect(reply.structuredContent.suppliers.map((s: any) => [s.supplier, s.preferred])).toEqual([
      ["Indus Paints", true],
      ["Punjab Tools Co", false],
    ]);
    expect(reply.structuredContent.recent_movements[0]).toMatchObject({ delta: 30, reason: "count" });
    const missing = await call(staff, "get_product", { product: "nothing-here" });
    expect(missing.isError).toBe(true);
  });

  it("lists suppliers", async () => {
    const reply = await call(staff, "list_suppliers");
    expect(reply.structuredContent.suppliers.map((s: any) => s.name)).toEqual(["Indus Paints", "Lahore Fasteners", "Punjab Tools Co"]);
  });
});

describe("reorder suggestions", () => {
  it("suggests whole reorder quantities, grouped by supplier, at the supplier's prices", async () => {
    const reply = await call(staff, "suggest_reorders");
    const by = Object.fromEntries(reply.structuredContent.suggestions.map((g: any) => [g.supplier, g]));
    expect(by["Lahore Fasteners"].lines.map((l: any) => [l.sku, l.quantity])).toEqual([["HW-001", 50], ["HW-008", 60]]);
    expect(by["Lahore Fasteners"].total).toBe(244);
    expect(by["Punjab Tools Co"].lines.map((l: any) => [l.sku, l.quantity])).toEqual([["HW-003", 12], ["HW-004", 6]]);
    expect(by["Punjab Tools Co"].total).toBe(501.6);
    expect(by["Indus Paints"].lines.map((l: any) => [l.sku, l.quantity])).toEqual([["HW-005", 24]]);
  });

  it("opens the reorder form with the same suggestions and saves nothing", async () => {
    const before = await sql("SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1", [acme.org]);
    const reply = await call(staff, "open_reorder_form");
    expect(reply.structuredContent.suggestions).toHaveLength(3);
    expect(await sql("SELECT count(*)::int AS n FROM purchase_orders WHERE org_id = $1", [acme.org])).toEqual(before);
  });
});

describe("the purchase order life", () => {
  let company: Company;
  let member: Tokens;
  beforeAll(async () => {
    company = await makeCompany("inv-life");
    member = (await addStaff(company, "inv-life-staff")).tokens;
  });

  it("creates an order at the supplier's prices, once per request key, and counts it as on order", async () => {
    const args = { supplier: "lahore fasteners", lines: [{ sku: "HW-001", quantity: 50 }], request_key: "key-0000-0001" };
    const made = await call(member, "create_purchase_order", args);
    expect(made.isError, made.content?.[0]?.text).toBeFalsy();
    expect(made.structuredContent).toMatchObject({ created: true, order: { po_no: "PO-1001", status: "pending_approval", total: 160, supplier: "Lahore Fasteners" } });
    const again = await call(member, "create_purchase_order", args);
    expect(again.structuredContent).toMatchObject({ created: false, order: { po_no: "PO-1001" } });
    expect(await sql("SELECT 1 FROM purchase_orders WHERE org_id = $1", [company.org])).toHaveLength(1);
    const stock = await call(member, "list_stock", { search: "HW-001" });
    expect(stock.structuredContent.items[0]).toMatchObject({ on_hand: 12, on_order: 50, status: "ok" });
  });

  it("refuses an unknown supplier, a product the supplier does not sell, and a repeated product", async () => {
    const bad = (args: Record<string, unknown>) => call(member, "create_purchase_order", args);
    expect((await bad({ supplier: "Nobody Ltd", lines: [{ sku: "HW-001", quantity: 1 }] })).content[0].text).toContain("No supplier named");
    expect((await bad({ supplier: "Lahore Fasteners", lines: [{ sku: "HW-004", quantity: 1 }] })).content[0].text).toContain("does not supply HW-004");
    expect((await bad({ supplier: "Lahore Fasteners", lines: [{ sku: "HW-001", quantity: 1 }, { sku: "hw-001", quantity: 2 }] })).content[0].text).toContain("listed twice");
    expect((await bad({ supplier: "Lahore Fasteners", lines: [{ sku: "HW-001", quantity: 0 }] })).isError).toBe(true);
    // A price from the caller is not a field: the supplier's own price list is used.
    const priced = await bad({ supplier: "Lahore Fasteners", lines: [{ sku: "HW-002", quantity: 2, unit_cost: 0.01 }], request_key: "key-0000-0002" });
    expect(priced.structuredContent.order.lines[0].unit_cost).toBe(5.5);
  });

  it("lets staff approve only up to the company's approval limit, and a manager anything", async () => {
    const refused = await call(member, "approve_purchase_order", { po_no: "PO-1001" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("403 Forbidden");
    expect((await sql("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_no = 'PO-1001'", [company.org]))[0].status).toBe("pending_approval");
    const settings = await call(company.tokens, "update_company_settings", { approval_limit: 200 });
    expect(settings.structuredContent.approvalLimit).toBe(200);
    expect((await call(member, "get_company_settings")).structuredContent.approvalLimit).toBe(200);
    const ok = await call(member, "approve_purchase_order", { po_no: "PO-1001" });
    expect(ok.structuredContent).toMatchObject({ status: "approved" });
    // PO-1002 is worth 11, so staff may approve it; a bigger one needs a manager.
    const big = await call(member, "create_purchase_order", { supplier: "Punjab Tools Co", lines: [{ sku: "HW-004", quantity: 6 }] });
    expect(big.structuredContent.order.total).toBe(384);
    expect((await call(member, "approve_purchase_order", { po_no: big.structuredContent.order.po_no })).isError).toBe(true);
    expect((await call(company.tokens, "approve_purchase_order", { po_no: big.structuredContent.order.po_no })).structuredContent.status).toBe("approved");
    // Approving again is refused: it is not pending any more.
    expect((await call(company.tokens, "approve_purchase_order", { po_no: "PO-1001" })).content[0].text).toContain("is approved, so it cannot be approved");
  });

  it("receives an approved order once, and adds its lines to stock once", async () => {
    expect((await call(member, "receive_delivery", { po_no: "PO-1002" })).content[0].text).toMatch(/PO-1002/);
    const replies = await Promise.all([call(member, "receive_delivery", { po_no: "PO-1001" }), call(member, "receive_delivery", { po_no: "PO-1001" })]);
    expect(replies.filter((r) => !r.isError)).toHaveLength(1);
    const rows = await sql("SELECT delta FROM stock_movements WHERE org_id = $1 AND reason = 'received' AND po_id = (SELECT po_id FROM purchase_orders WHERE org_id = $1 AND po_no = 'PO-1001')", [company.org]);
    expect(rows).toEqual([{ delta: 50 }]);
    const stock = await call(member, "list_stock", { search: "HW-001" });
    expect(stock.structuredContent.items[0]).toMatchObject({ on_hand: 62, on_order: 0 });
    expect((await call(company.tokens, "get_purchase_order", { po_no: "PO-1001" })).structuredContent.status).toBe("received");
  });

  it("refuses to receive an order that is not approved", async () => {
    const pending = await call(member, "create_purchase_order", { supplier: "Indus Paints", lines: [{ sku: "HW-005", quantity: 24 }] });
    const reply = await call(member, "receive_delivery", { po_no: pending.structuredContent.order.po_no });
    expect(reply.content[0].text).toContain("is pending_approval, so it cannot be received");
    expect(await sql("SELECT 1 FROM stock_movements WHERE org_id = $1 AND po_id IS NOT NULL AND reason = 'received' AND product_id = (SELECT product_id FROM products WHERE org_id = $1 AND sku = 'HW-005')", [company.org])).toEqual([]);
  });

  it("cancels only for a manager, and only after the user agrees", async () => {
    const made = await call(member, "create_purchase_order", { supplier: "Indus Paints", lines: [{ sku: "HW-006", quantity: 3 }] });
    const po_no = made.structuredContent.order.po_no;
    expect((await call(member, "cancel_purchase_order", { po_no })).content[0].text).toContain("403 Forbidden");
    const asked = await once(company.tokens, "cancel_purchase_order", { po_no });
    expect(asked.content[0].text).toContain("Confirmation needed");
    expect((await sql("SELECT status FROM purchase_orders WHERE org_id = $1 AND po_no = $2", [company.org, po_no]))[0].status).toBe("pending_approval");
    expect((await call(company.tokens, "cancel_purchase_order", { po_no })).structuredContent).toEqual({ po_no, status: "cancelled" });
    // A received order cannot be cancelled.
    expect((await call(company.tokens, "cancel_purchase_order", { po_no: "PO-1001" })).content[0].text).toContain("cannot be cancelled");
  });

  it("lists orders newest first and pages them", async () => {
    const first = await call(member, "list_purchase_orders", { limit: 2 });
    const nums = first.structuredContent.orders.map((o: any) => Number(o.po_no.slice(3)));
    expect(nums[0]).toBeGreaterThan(nums[1]);
    const second = await call(member, "list_purchase_orders", { limit: 2, cursor: first.structuredContent.nextCursor });
    expect(Number(second.structuredContent.orders[0].po_no.slice(3))).toBeLessThan(nums[1]);
    const open = await call(member, "list_purchase_orders", { open: true });
    for (const o of open.structuredContent.orders) expect(["pending_approval", "approved"]).toContain(o.status);
  });
});

describe("stock movements", () => {
  let company: Company;
  beforeAll(async () => {
    company = await makeCompany("inv-move");
  });

  it("records a sale, refuses to go below zero, and keeps the ledger", async () => {
    const sold = await call(company.tokens, "record_stock_movement", { product: "HW-002", delta: -5, reason: "sold" });
    expect(sold.structuredContent).toMatchObject({ delta: -5, on_hand: 43 });
    const below = await call(company.tokens, "record_stock_movement", { product: "HW-002", delta: -1000, reason: "sold" });
    expect(below.content[0].text).toContain("below zero");
    expect((await call(company.tokens, "get_product", { product: "HW-002" })).structuredContent.product.on_hand).toBe(43);
  });

  it("never lets two sales at once take the last units", async () => {
    const replies = await Promise.all(Array.from({ length: 5 }, () => call(company.tokens, "record_stock_movement", { product: "HW-003", delta: -1, reason: "sold" })));
    // HW-003 starts with 3 units on hand, so exactly 3 of the 5 concurrent sales succeed.
    expect(replies.filter((r) => !r.isError)).toHaveLength(3);
    const more = await Promise.all(Array.from({ length: 4 }, () => call(company.tokens, "record_stock_movement", { product: "HW-004", delta: -1, reason: "sold" })));
    // HW-004 has none on hand.
    expect(more.every((r) => r.isError)).toBe(true);
    expect((await sql("SELECT coalesce(sum(delta), 0)::int AS n FROM stock_movements WHERE org_id = $1 AND product_id = (SELECT product_id FROM products WHERE org_id = $1 AND sku = 'HW-003')", [company.org]))[0].n).toBe(0);
  });

  it("asks before a write-off, and does not let a delivery be recorded by hand", async () => {
    const asked = await once(company.tokens, "record_stock_movement", { product: "HW-007", delta: -2, reason: "adjustment" });
    expect(asked.content[0].text).toContain("Confirmation needed");
    expect((await call(company.tokens, "record_stock_movement", { product: "HW-007", delta: -2, reason: "adjustment" })).structuredContent.on_hand).toBe(14);
    const received = await once(company.tokens, "record_stock_movement", { product: "HW-007", delta: 5, reason: "received" });
    expect(received.isError).toBe(true);
  });
});

describe("the dashboard", () => {
  it("counts every product, not just a page", async () => {
    const reply = await call(staff, "show_inventory_dashboard");
    expect(reply.structuredContent.kpis).toMatchObject({ products: 8, low_stock: 4, out_of_stock: 1, open_orders: 0, pending_approval: 0 });
    expect(reply.structuredContent.kpis.units_on_hand).toBe(12 + 48 + 3 + 0 + 9 + 30 + 16 + 22);
    expect(reply.structuredContent.low_stock[0].sku).toBe("HW-004");
  });
});

describe("the audit log", () => {
  it("records who called which tool and how it ended, and nothing from the arguments", async () => {
    await call(staff, "list_stock", { search: "secret-search-text" });
    const rows = await sql("SELECT tool, outcome FROM audit_log WHERE org_id = $1", [acme.org]);
    expect(rows.some((r) => r.tool === "list_stock" && r.outcome === "ok")).toBe(true);
    expect(JSON.stringify(await sql("SELECT * FROM audit_log WHERE org_id = $1", [acme.org]))).not.toContain("secret-search-text");
  });
});
