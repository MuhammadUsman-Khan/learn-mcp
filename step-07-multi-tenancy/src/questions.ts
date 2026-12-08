import { z } from "zod";

// The only SQL the model can reach. Each query is fixed and reviewed, and takes
// the same three parameters:
//   $1 the signed-in user's company, from the verified token
//   $2 the first day of one month, or null for all the data
//   $3 the most rows to return
// Every table is filtered by org_id, and every join matches org_id too.

const IN_PERIOD = `($2::date IS NULL OR (o.order_date >= $2::date AND o.order_date < $2::date + interval '1 month'))`;

const LINES = `FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND ${IN_PERIOD}`;

export const REVENUE = `round(sum(i.quantity * i.unit_price), 2)::float8`;

const productRanking = (order: string) => `SELECT p.name AS product,
    sum(i.quantity)::int AS units, ${REVENUE} AS revenue
  ${LINES}
  GROUP BY p.product_id, p.name ORDER BY ${order} DESC, product LIMIT $3`;

// The same lines between two dates, for get_sales_summary: $2 and $3 are the
// first and last day (or null), so $4 is its row limit.
export const LINES_BETWEEN = `FROM orders o
  JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
  WHERE o.org_id = $1 AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)`;

// Months are listed newest first, so a short limit keeps the recent ones.
const byMonth = (columns: string) => `SELECT to_char(o.order_date, 'YYYY-MM') AS month, ${columns}
  ${LINES}
  GROUP BY 1 ORDER BY 1 DESC LIMIT $3`;

export const QUESTIONS = {
  monthly_revenue: {
    title: "Revenue by month",
    sql: byMonth(`${REVENUE} AS revenue`),
  },
  monthly_order_count: {
    title: "Orders by month",
    sql: byMonth(`count(DISTINCT o.order_id)::int AS orders`),
  },
  average_order_value: {
    title: "Average order value by month",
    sql: byMonth(`round(sum(i.quantity * i.unit_price) / count(DISTINCT o.order_id), 2)::float8 AS average_order_value`),
  },
  top_products: {
    title: "Top products by revenue",
    sql: productRanking("revenue"),
  },
  top_products_by_units: {
    title: "Top products by units sold",
    sql: productRanking("units"),
  },
  best_customers: {
    title: "Best customers by revenue",
    sql: `SELECT c.name AS customer, c.city, count(DISTINCT o.order_id)::int AS orders, ${REVENUE} AS revenue
      FROM orders o
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY c.customer_id, c.name, c.city ORDER BY revenue DESC, customer LIMIT $3`,
  },
  revenue_by_category: {
    title: "Revenue by product category",
    sql: `SELECT g.name AS category, ${REVENUE} AS revenue
      FROM orders o
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      JOIN categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
      WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY g.category_id, g.name ORDER BY revenue DESC, category LIMIT $3`,
  },
  revenue_by_city: {
    title: "Revenue by the customer's current city",
    sql: `SELECT c.city, count(DISTINCT c.customer_id)::int AS customers, ${REVENUE} AS revenue
      FROM orders o
      JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY c.city ORDER BY revenue DESC, c.city LIMIT $3`,
  },
  repeat_customers: {
    title: "Customers with more than one order",
    sql: `SELECT c.name AS customer, count(*)::int AS orders, max(o.order_date)::text AS last_order
      FROM orders o
      JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
      WHERE o.org_id = $1 AND ${IN_PERIOD}
      GROUP BY c.customer_id, c.name HAVING count(*) > 1 ORDER BY orders DESC, customer LIMIT $3`,
  },
  price_changes: {
    title: "Products sold at more than one price",
    sql: `SELECT p.name AS product, min(i.unit_price)::float8 AS lowest_sold_price,
        max(i.unit_price)::float8 AS highest_sold_price, p.list_price::float8 AS list_price_now
      ${LINES}
      GROUP BY p.product_id, p.name, p.list_price
      HAVING min(i.unit_price) <> max(i.unit_price) ORDER BY product LIMIT $3`,
  },
} as const;

export type QuestionName = keyof typeof QUESTIONS;
export const QuestionName = z.enum(Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]]);
