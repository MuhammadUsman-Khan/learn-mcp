// The arithmetic of a report. The database adds up each month; this only joins
// the twelve months together, which keeps the CPU time of a step small.
import { monthAt, type Report } from "./shapes";

/** [id, name, orders, units, paisa]. Money is whole paisa, so adding it never drifts. */
export type Group = [id: number, name: string, orders: number, units: number, paisa: number];
export type Month = { orders: number; units: number; paisa: number; products: Group[]; customers: Group[] };

// A step may save at most 1 MiB, and this many groups stays well under it.
export const MAX_GROUPS = 3000;

const LINES = `FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE o.org_id = $1 AND o.order_date >= $2::date AND o.order_date < $2::date + interval '1 month'`;
const MEASURES = `count(DISTINCT o.order_id)::int, sum(i.quantity)::int, (sum(i.quantity * i.unit_price) * 100)::bigint`;

// One statement, so a month's totals and groups come from the same moment.
// $1 company, $2 first day of the month, $3 most groups.
export const MONTH = `SELECT
  (SELECT json_build_array(${MEASURES}) ${LINES}) AS totals,
  (SELECT coalesce(json_agg(g.row), '[]') FROM (
     SELECT json_build_array(i.product_id,
       (SELECT p.name FROM products p WHERE p.org_id = $1 AND p.product_id = i.product_id), ${MEASURES}) AS row
     ${LINES} GROUP BY i.product_id LIMIT $3) g) AS products,
  (SELECT coalesce(json_agg(g.row), '[]') FROM (
     SELECT json_build_array(o.customer_id,
       (SELECT c.name FROM customers c WHERE c.org_id = $1 AND c.customer_id = o.customer_id), ${MEASURES}) AS row
     ${LINES} GROUP BY o.customer_id LIMIT $3) g) AS customers`;

const rupees = (paisa: number) => paisa / 100;

/** Adds each id's months together, highest revenue first. */
function ranked(months: Group[][]) {
  const byId = new Map<number, Group>();
  for (const [id, name, orders, units, paisa] of months.flat()) {
    const sum = byId.get(id) ?? [id, name, 0, 0, 0];
    byId.set(id, [id, name, sum[2] + orders, sum[3] + units, sum[4] + paisa]);
  }
  return [...byId.values()]
    .sort((a, b) => b[4] - a[4] || a[1].localeCompare(b[1]))
    .map(([, name, orders, units, paisa]) => ({ name, orders, units, revenue: rupees(paisa) }));
}

/** `months` are consecutive, starting at `startMonth` of `year`. */
export function compute(year: number, months: Month[], startMonth = 1): Report {
  const add = (key: "orders" | "units" | "paisa") => months.reduce((sum, m) => sum + m[key], 0);
  return {
    year,
    currency: "PKR",
    totals: { orders: add("orders"), units: add("units"), revenue: rupees(add("paisa")) },
    months: months.map((m, i) => ({
      month: monthAt(year, startMonth, i),
      orders: m.orders,
      units: m.units,
      revenue: rupees(m.paisa),
    })),
    products: ranked(months.map((m) => m.products)),
    customers: ranked(months.map((m) => m.customers)),
  };
}
