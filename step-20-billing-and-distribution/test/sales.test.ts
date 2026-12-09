// The three sales tools, checked against figures worked out another way: straight
// from the flat spreadsheet rows, split in JavaScript.
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { QUESTIONS } from "../src/questions";
import { seed, sql, urls } from "./database";
import { ask, Browser, callTool, mockClientMetadata, rpc, type Tokens } from "./helpers";

let me: Tokens;
let org: string;
type Line = { order: string; date: string; email: string; product: string; price: number; qty: number };
let lines: Line[];

beforeAll(async () => {
  mockClientMetadata();
  const rep = await new Browser("rep").signUp();
  org = (await rep.companies())[0]!.id;
  await seed("demo-karachi", org);
  me = await rep.connect();
  const rows = await sql("SELECT * FROM staging.flat_sales WHERE org_id = $1", [org]);
  lines = rows.flatMap((r) =>
    r.product_name.split("; ").map((product: string, i: number) => ({
      order: r.order_no,
      date: r.order_date,
      email: r.customer_email,
      product,
      price: Number(r.unit_price.split("; ")[i]),
      qty: Number(r.quantity.split("; ")[i]),
    })),
  );
});

const revenue = (of: Line[]) => of.reduce((sum, l) => sum + l.price * l.qty, 0);
const compare = async (question: string) =>
  (await callTool(me, "compare_designs", { question })).result.structuredContent;

describe("tool list", () => {
  it("offers tools that take no company, user or SQL, and only the marked ones write", async () => {
    const tools = (await rpc(me, "tools/list")).result.tools;
    expect(tools.map((t: any) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_playbook",
      "get_company_settings",
      "get_import_status",
      "get_my_plan",
      "get_report_status",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_order_options",
      "list_orders",
      "list_recent_events",
      "open_order_form",
      "remove_member",
      "search_sales_policy",
      "show_dashboard",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    for (const tool of tools) {
      const writes = ["add_policy_document", "create_order", "invite_member", "remove_member", "update_company_playbook", "update_company_settings", "add_to_draft", "clear_draft", "submit_draft", "bulk_import_orders", "start_sales_report", "generate_sales_report", "approve_report", "upgrade_plan"];
      expect(tool.annotations.readOnlyHint, tool.name).toBe(!writes.includes(tool.name));
      for (const input of Object.keys(tool.inputSchema.properties ?? {})) {
        expect(input).not.toMatch(/org|company|user|tenant|sql|query/i);
      }
    }
    const { capabilities } = (await rpc(me, "server/discover")).result;
    expect(capabilities.tools.listChanged).toBe(false);
    // The only listed resources are the static screens.
    expect(capabilities.resources.listChanged).toBe(false);
  });
});

describe("describe_schema", () => {
  it("shows the five tables with the company in every key", async () => {
    const { tables } = (await callTool(me, "describe_schema")).result.structuredContent;
    expect(tables.map((t: any) => t.table)).toEqual(["customers", "categories", "products", "orders", "order_items"]);
    for (const table of tables) {
      expect(table.primaryKey).toMatch(/^PRIMARY KEY \(org_id, /);
      for (const key of table.foreignKeys) expect(key).toMatch(/^FOREIGN KEY \(org_id, /);
      for (const column of table.columns) expect(column.nullable, column.name).toBe(["created_by", "description", "source_key"].includes(column.name));
    }
  });
});

describe("answer_business_question", () => {
  it("answers all ten questions", async () => {
    const names = Object.keys(QUESTIONS);
    expect(names).toHaveLength(10);
    for (const question of names) {
      const result = await ask(me, question);
      expect(result.isError, question).toBeFalsy();
      expect(result.structuredContent.rows.length, question).toBeGreaterThan(0);
    }
  });

  it("matches monthly revenue worked out from the spreadsheet", async () => {
    const { rows, salesDataFrom, salesDataTo } = (await ask(me, "monthly_revenue")).structuredContent;
    expect(rows).toHaveLength(12);
    expect(salesDataFrom.slice(0, 7)).toBe("2025-12");
    expect(salesDataTo.slice(0, 7)).toBe("2026-11");
    for (const { month, revenue: got } of rows) {
      expect(got, month).toBe(revenue(lines.filter((l) => l.date.startsWith(month))));
    }
  });

  it("finds who bought the most in one month", async () => {
    const november = lines.filter((l) => l.date.startsWith("2026-11"));
    const best = Math.max(...[...new Set(november.map((l) => l.email))].map((e) => revenue(november.filter((l) => l.email === e))));
    const result = (await ask(me, "best_customers", { month: "2026-11", limit: 1 })).structuredContent;
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].revenue).toBe(best);
  });

  it("keeps the price charged when the list price has changed", async () => {
    const rice = (await ask(me, "price_changes")).structuredContent.rows.find((r: any) => r.product === "Basmati Rice 25 kg");
    expect(rice).toMatchObject({ lowest_sold_price: 7200, highest_sold_price: 7800, list_price_now: 7800 });
  });

  it("returns no rows for a month without sales, and treats a blank month as all", async () => {
    expect((await ask(me, "top_products", { month: "2020-01" })).structuredContent.rows).toEqual([]);
    expect((await ask(me, "top_products", { month: "" })).structuredContent.month).toBeNull();
  });

  it("rejects SQL, an unknown question, a bad month and a huge limit", async () => {
    for (const args of [
      { question: "SELECT * FROM customers" },
      { question: "monthly_revenue", month: "2026-13" },
      { question: "monthly_revenue", month: "2026-11'; DROP TABLE orders; --" },
      { question: "monthly_revenue", limit: 5000 },
    ]) {
      const reply = await callTool(me, "answer_business_question", args);
      expect(reply.error ?? reply.result.isError, JSON.stringify(args)).toBeTruthy();
    }
    expect((await sql("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org]))[0].n).toBeGreaterThan(0);
  });

  it("cannot write, even if a statement tried to", async () => {
    await expect(
      forTenant({ connectionString: urls.TEST_APP_URL, orgId: org }, (query) =>
        query("DELETE FROM order_items WHERE org_id = $1", [org]),
      ),
    ).rejects.toThrow(/read-only/);
  });
});

describe("compare_designs", () => {
  it("shows the spreadsheet total falling short and the 3NF total matching", async () => {
    const result = await compare("total_revenue");
    expect(result.normalized[0].revenue).toBe(revenue(lines));
    expect(result.flat[0].revenue).toBeLessThan(revenue(lines));
    expect(result.flat[0].rows_left_out).toBeGreaterThan(0);
  });

  it("shows a customer with two cities in the spreadsheet and one in the database", async () => {
    const result = await compare("customer_cities");
    expect(new Set(result.flat.map((r: any) => r.city))).toEqual(new Set(["Karachi", "Lahore"]));
    expect(result.normalized).toEqual([{ email: "orders@alnoor.example", name: "Al-Noor Traders", city: "Lahore" }]);
    expect(result.anomalies.update[0].names).toContain("Al Noor Traders");
    expect(result.anomalies.delete.map((r: any) => r.name)).toContain("Thar Mini Market");
    expect(result.anomalies.severalValuesInOneCell.length).toBeGreaterThan(0);
  });

  it("counts units the same as the split spreadsheet", async () => {
    const { normalized, flat } = await compare("product_sales");
    for (const { product, units } of normalized) {
      expect(units, product).toBe(lines.filter((l) => l.product === product).reduce((n, l) => n + l.qty, 0));
    }
    expect(flat.some((r: any) => r.product.includes("; "))).toBe(true);
  });
});

describe("text for clients that read only text", () => {
  it("carries the figures, not just a headline", async () => {
    const answer = await ask(me, "monthly_revenue");
    expect(answer.content[0].text).toContain(`revenue: ${answer.structuredContent.rows[0].revenue}`);
    const compared = (await callTool(me, "compare_designs", { question: "customer_cities" })).result;
    expect(compared.content[0].text).toContain("city: Karachi");
    const schema = (await callTool(me, "describe_schema")).result;
    expect(schema.content[0].text).toContain("FOREIGN KEY (org_id, customer_id)");
  });
});

describe("seeding", () => {
  it("refuses to seed a company twice, or to write into a demo company", async () => {
    await expect(seed("demo-lahore", org)).rejects.toThrow("already has sales data");
    await expect(seed("demo-karachi", "demo-lahore")).rejects.toThrow("your own company");
  });
});
