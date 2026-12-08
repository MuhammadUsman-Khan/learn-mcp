import { z } from "zod";
import type { Query } from "./db";

// The same question asked of the spreadsheet and of the 3NF tables. Every
// statement is fixed and takes only the signed-in user's company as $1.

export const Comparison = z.enum(["total_revenue", "customer_cities", "product_sales"]);
export type Comparison = z.infer<typeof Comparison>;

const Row = z.record(z.string(), z.union([z.string(), z.number(), z.null()]));
type Row = z.infer<typeof Row>;

export const ComparisonResult = z.object({
  question: Comparison,
  flat: z.array(Row).describe("Answer from the flat spreadsheet table"),
  normalized: z.array(Row).describe("Answer from the 3NF tables"),
  explanation: z.string(),
  anomalies: z.object({
    severalValuesInOneCell: z.array(Row),
    update: z.array(Row).describe("Customers the spreadsheet gives two cities or two names"),
    delete: z.array(Row).describe("Customers who would vanish if their one order were deleted"),
    insert: z.array(Row).describe("What the normalized design can store and the spreadsheet cannot"),
  }),
});

// A spreadsheet sum can only use cells that hold one number.
const ONE_NUMBER = `quantity ~ '^[0-9]+$' AND unit_price ~ '^[0-9]+([.][0-9]+)?$'`;

const COMPARISONS: Record<Comparison, { flat: string; normalized: string; explanation: string }> = {
  total_revenue: {
    flat: `SELECT round(coalesce(sum(CASE WHEN ${ONE_NUMBER} THEN quantity::numeric * unit_price::numeric END), 0), 2)::float8 AS revenue,
        count(*) FILTER (WHERE NOT (${ONE_NUMBER}))::int AS rows_left_out
      FROM staging.flat_sales WHERE org_id = $1`,
    normalized: `SELECT round(coalesce(sum(quantity * unit_price), 0), 2)::float8 AS revenue
      FROM order_items WHERE org_id = $1`,
    explanation:
      "The spreadsheet total is too low: rows with several products in one cell cannot be multiplied, so a simple sum leaves them out. 1NF gives each product its own row.",
  },
  customer_cities: {
    flat: `SELECT customer_email AS email, customer_name AS name, customer_city AS city, count(*)::int AS rows,
        min(order_date) AS first_seen, max(order_date) AS last_seen
      FROM staging.flat_sales
      WHERE org_id = $1 AND customer_email IN (
        SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
        GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
      GROUP BY 1, 2, 3 ORDER BY 1, first_seen, city`,
    normalized: `SELECT email, name, city FROM customers
      WHERE org_id = $1 AND email IN (
        SELECT customer_email FROM staging.flat_sales WHERE org_id = $1
        GROUP BY customer_email HAVING count(DISTINCT customer_city) > 1)
      ORDER BY email`,
    explanation:
      "The spreadsheet repeats the city on every row, so when the customer moved, new rows got the new city while old rows, and at least one later row, kept the old one. In 3NF the city is stored once, in customers. It holds the current city, not a history of moves.",
  },
  product_sales: {
    flat: `SELECT product_name AS product,
        sum(CASE WHEN quantity ~ '^[0-9]+$' THEN quantity::int END)::int AS units
      FROM staging.flat_sales WHERE org_id = $1
      GROUP BY product_name ORDER BY units DESC NULLS LAST, product LIMIT 30`,
    normalized: `SELECT p.name AS product, sum(i.quantity)::int AS units
      FROM order_items i JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = $1 GROUP BY p.product_id, p.name ORDER BY units DESC, product LIMIT 30`,
    explanation:
      "The spreadsheet lists combined cells such as 'A; B' as if they were products of their own, and their units are missing from the real products. The normalized units are complete.",
  },
};

const ANOMALIES = {
  severalValuesInOneCell: `SELECT order_no, product_name, quantity FROM staging.flat_sales
    WHERE org_id = $1 AND product_name LIKE '%; %' ORDER BY row_no LIMIT 5`,
  update: `SELECT customer_email AS email,
      string_agg(DISTINCT customer_name, ' | ') AS names, string_agg(DISTINCT customer_city, ' | ') AS cities
    FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email
    HAVING count(DISTINCT customer_name) > 1 OR count(DISTINCT customer_city) > 1
    ORDER BY email LIMIT 10`,
  delete: `SELECT min(customer_name) AS name, customer_email AS email, min(order_no) AS only_order
    FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_email
    HAVING count(DISTINCT order_no) = 1 ORDER BY email LIMIT 10`,
  // A product or customer with no sale is fine in 3NF. A spreadsheet row needs an order.
  insert: `SELECT 'A new product or customer needs an invented order to get a row' AS spreadsheet,
      (SELECT count(*) FROM products WHERE org_id = $1)::int AS products_stored_on_their_own,
      (SELECT count(*) FROM customers WHERE org_id = $1)::int AS customers_stored_on_their_own`,
};

export async function compareDesigns(query: Query, orgId: string, question: Comparison) {
  const { flat, normalized, explanation } = COMPARISONS[question];
  const run = (sql: string) => query<Row>(sql, [orgId]);
  return {
    question,
    flat: await run(flat),
    normalized: await run(normalized),
    explanation,
    anomalies: {
      severalValuesInOneCell: await run(ANOMALIES.severalValuesInOneCell),
      update: await run(ANOMALIES.update),
      delete: await run(ANOMALIES.delete),
      insert: await run(ANOMALIES.insert),
    },
  };
}
