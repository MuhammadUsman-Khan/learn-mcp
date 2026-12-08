import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { Comparison, ComparisonResult, compareDesigns } from "./compare";
import { readDatabase, type Query } from "./db";
import { isAdmin, type Identity } from "./identity";
import { QuestionName, QUESTIONS } from "./questions";
import { describeSchema, Schema } from "./schema";

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

const Answer = z.object({
  question: QuestionName,
  title: z.string(),
  month: z.string().nullable(),
  salesDataFrom: z.string().nullable(),
  salesDataTo: z.string().nullable(),
  currency: z.literal("PKR"),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))),
});

const failed = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });

const NO_DATA =
  "Your company has no sales data yet. Ask the person who runs this server to load it for your company. Do not invent figures.";

// The model gets a short, recoverable message. The detail stays in the logs.
async function withDatabase<T>(connectionString: string, work: (query: Query) => Promise<T>) {
  try {
    return await readDatabase(connectionString, work);
  } catch (error) {
    console.error("database error:", (error as Error).message);
    return null;
  }
}

const UNAVAILABLE = "The sales database could not be reached. Try again in a moment.";

// Some clients show the model only the text, so it carries the rows too, compactly.
const text = (...lines: string[]) => ({ type: "text" as const, text: lines.join("\n") });
const rowLines = (rows: Record<string, string | number | null>[]) =>
  rows.length
    ? rows.map((row) => "- " + Object.entries(row).map(([k, v]) => `${k}: ${v ?? "none"}`).join(", "))
    : ["- no rows"];

export function registerSalesTools(server: McpServer, connectionString: string, who: Identity): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Show the design of the sales database: its tables, columns, primary keys, foreign keys and constraints. Use when the user asks how the data is organised, what is stored, or why it is split into several tables. It returns no sales figures: use answer_business_question for those.",
      inputSchema: z.object({}),
      outputSchema: Schema,
      annotations: READ_ONLY,
    },
    async () => {
      const schema = await withDatabase(connectionString, describeSchema);
      if (!schema) return failed(UNAVAILABLE);
      const tables = schema.tables.map((t) => {
        const columns = t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ");
        return `${t.table} (${columns}). ${[t.primaryKey, ...t.unique, ...t.foreignKeys, ...t.checks].join("; ")}`;
      });
      return { content: [text(...tables, ...schema.notes)], structuredContent: schema };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a sales question",
      description:
        "Answer a question about your company's sales (revenue, orders, products, customers, cities, categories, prices) by picking one of the named questions. Amounts are in PKR. Use month for a single month: for 'last month' pass the previous calendar month. Without month it covers all the data. Month-by-month questions list the newest month first. For anything the named questions do not cover, say so instead of guessing.",
      inputSchema: z.object({
        question: QuestionName.describe(
          "monthly_revenue, monthly_order_count, average_order_value (each per month); top_products (by revenue); top_products_by_units; best_customers ('who bought the most'); revenue_by_category; revenue_by_city; repeat_customers; price_changes (products sold at different prices)",
        ),
        // Some clients send an empty string for a field left blank.
        month: z.union([Month, z.literal("")]).optional().describe("One month as YYYY-MM, such as 2026-11"),
        limit: z.number().int().min(1).max(50).default(12).describe("Most rows to return"),
      }),
      outputSchema: Answer,
      annotations: READ_ONLY,
    },
    async ({ question, month, limit }) => {
      const { title, sql } = QUESTIONS[question];
      const found = await withDatabase(connectionString, async (query) => {
        const [range] = await query<{ first: string | null; last: string | null }>(
          "SELECT min(order_date)::text AS first, max(order_date)::text AS last FROM orders WHERE org_id = $1",
          [who.orgId],
        );
        const rows = await query<Record<string, string | number | null>>(sql, [
          who.orgId,
          month ? `${month}-01` : null,
          limit,
        ]);
        return { range: range!, rows };
      });
      if (!found) return failed(UNAVAILABLE);
      if (!found.range.first) return failed(NO_DATA);
      const answer = {
        question,
        title,
        month: month || null,
        salesDataFrom: found.range.first,
        salesDataTo: found.range.last,
        currency: "PKR" as const,
        rows: found.rows,
      };
      const heading = `${title}${month ? ` in ${month}` : ""}, amounts in PKR. Sales data runs from ${found.range.first} to ${found.range.last}.`;
      return { content: [text(heading, ...rowLines(found.rows))], structuredContent: answer };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the database",
      description:
        "Ask the same question of the old flat sales spreadsheet and of the normalized tables, and show the spreadsheet's anomalies. Use when the user asks why the old spreadsheet gave different or wrong answers (customer_cities: a customer with two cities; total_revenue: totals that do not add up; product_sales: odd product rows), or why normalization matters. For ordinary sales questions use answer_business_question.",
      inputSchema: z.object({ question: Comparison }),
      outputSchema: ComparisonResult,
      annotations: READ_ONLY,
    },
    async ({ question }) => {
      const result = await withDatabase(connectionString, async (query) => {
        const [any] = await query("SELECT 1 FROM staging.flat_sales WHERE org_id = $1 LIMIT 1", [who.orgId]);
        return any ? compareDesigns(query, who.orgId, question) : "empty";
      });
      if (!result) return failed(UNAVAILABLE);
      if (result === "empty") return failed(NO_DATA);
      const { severalValuesInOneCell, update, delete: lost, insert } = result.anomalies;
      const summary = text(
        result.explanation,
        "Spreadsheet:", ...rowLines(result.flat),
        "Normalized tables:", ...rowLines(result.normalized),
        "Several values in one cell:", ...rowLines(severalValuesInOneCell),
        "Update anomaly:", ...rowLines(update),
        "Delete anomaly:", ...rowLines(lost),
        "Insert anomaly:", ...rowLines(insert),
      );
      return { content: [summary], structuredContent: result };
    },
  );
}

export function registerCompanyTools(server: McpServer, db: D1Database, who: Identity): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company with their email and role. Only company admins may use it. It cannot look at any other company.",
      inputSchema: z.object({}), // no company or user id, ever
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was read from the member table for this request.
      if (!isAdmin(who.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only a company admin can list members. Ask your company admin for this list.",
            },
          ],
        };
      }
      const { results } = await db
        .prepare(
          `SELECT u.name, u.email, m.role FROM member m JOIN "user" u ON u.id = m.userId
           WHERE m.organizationId = ? ORDER BY m.createdAt LIMIT 100`,
        )
        .bind(who.orgId)
        .all<{ name: string; email: string; role: string }>();
      const lines = results.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: { members: results },
      };
    },
  );
}
