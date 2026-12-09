// list_orders and create_order. Every statement is fixed, takes the company as
// $1 and filters on org_id, with row-level security behind it as a second guard.
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Query } from "./db";
import { publishPending, recordOrderEvents } from "./events/outbox";
import type { Identity } from "./identity";
import { failed, READ_ONLY, text, UNAVAILABLE, withDatabase } from "./reply";
import { Order, OrderList, SavedOrder } from "./shapes";
import type { Tenant } from "./tenant/context";
import { limited } from "./tenant/user-state";
import { SCREENS } from "./widgets";

// Some clients send an empty string for a field left blank.
export const optionalDate = z.union([z.iso.date(), z.literal("")]).optional();
const name = z.string().trim().min(1).max(120);
const optionalName = z.union([name, z.literal("")]).optional();

export const orderLine = (o: Order) =>
  `- ${o.order_no}, ${o.order_date}, ${o.customer} <${o.customer_email}>, total ${o.total}: ` +
  o.items.map((i) => `${i.quantity} x ${i.product} at ${i.unit_price}`).join("; ");

// The cursor is the sort position of the last order sent. It is not secret and
// grants nothing: the company still comes from the token.
const Position = z.tuple([z.iso.date(), z.string().regex(/^\d{1,18}$/)]);
const encodeCursor = (position: z.infer<typeof Position>) => btoa(JSON.stringify(position));
function decodeCursor(cursor: string) {
  try {
    return Position.parse(JSON.parse(atob(cursor)));
  } catch {
    return null;
  }
}

// $2/$3 dates, $4 customer, $5 product, $6/$7 cursor position, $8 page size + 1.
const PAGE = `SELECT o.order_id::text AS id, o.order_no, o.order_date::text AS order_date,
    c.name AS customer, c.email AS customer_email,
    (SELECT json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price)
              ORDER BY p.name)
       FROM order_items i
       JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE i.org_id = $1 AND i.order_id = o.order_id) AS items,
    (SELECT round(sum(i.quantity * i.unit_price), 2)::float8
       FROM order_items i WHERE i.org_id = $1 AND i.order_id = o.order_id) AS total
  FROM orders o
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  WHERE o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR lower(c.email) = lower($4) OR lower(c.name) = lower($4))
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1 FROM order_items i
      JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
      WHERE i.org_id = $1 AND i.order_id = o.order_id AND lower(p.name) = lower($5)))
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::bigint))
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;

const NOT_FOUND_CUSTOMER =
  "Customer not found in your company's records. Give the customer's exact email or name, as list_orders shows it.";
const notFoundProduct = (line: number) =>
  `Product on item ${line} not found in your company's records. Give the exact product name, as list_orders or answer_business_question shows it.`;

/** A mistake the user can fix. Throwing it rolls the transaction back. */
export class Refused extends Error {}

type NewOrder = { customer: string; order_date: string; items: { product: string; quantity: number }[] };

/** The one customer with that name or email in the company. */
export async function findCustomer(query: Query, orgId: string, wanted: string) {
  const customers = await query<{ id: string; name: string; email: string }>(
    `SELECT customer_id::text AS id, name, email FROM customers
     WHERE org_id = $1 AND (lower(email) = lower($2) OR lower(name) = lower($2)) LIMIT 2`,
    [orgId, wanted],
  );
  if (customers.length > 1) throw new Refused("Several customers have that name. Give the customer's email instead.");
  const customer = customers[0];
  if (!customer) throw new Refused(NOT_FOUND_CUSTOMER);
  return customer;
}

/** The product's name as the company writes it. */
export async function findProduct(query: Query, orgId: string, wanted: string): Promise<string> {
  const [product] = await query<{ name: string }>(
    "SELECT name FROM products WHERE org_id = $1 AND lower(name) = lower($2) LIMIT 1",
    [orgId, wanted],
  );
  if (!product) {
    throw new Refused("Product not found in your company's records. Give the exact product name, as find_products shows it.");
  }
  return product.name;
}

// The order a submission already made, if any.
const BY_SOURCE = `SELECT o.order_no, o.order_date::text AS order_date, c.name AS customer, c.email AS customer_email,
    (SELECT json_agg(json_build_object('product', p.name, 'quantity', i.quantity, 'unit_price', i.unit_price)
              ORDER BY p.name)
       FROM order_items i
       JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE i.org_id = $1 AND i.order_id = o.order_id) AS items,
    (SELECT round(sum(i.quantity * i.unit_price), 2)::float8
       FROM order_items i WHERE i.org_id = $1 AND i.order_id = o.order_id) AS total
  FROM orders o
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  WHERE o.org_id = $1 AND o.source_key = $2`;

async function insertOrder(query: Query, who: Identity, order: NewOrder, sourceKey: string | null): Promise<Order> {
  // One writer at a time per company, for the order numbers (a shared sequence
  // would tell a company how busy the others are). Taken before looking for the
  // source key, so a retry waits for a save still in flight and then sees it.
  await query("SELECT pg_advisory_xact_lock(hashtext($1))", [who.orgId]);
  if (sourceKey) {
    const [made] = await query<Order>(BY_SOURCE, [who.orgId, sourceKey]);
    if (made) return made;
  }
  const customer = await findCustomer(query, who.orgId, order.customer);

  const [next] = await query<{ n: number }>(
    `SELECT coalesce(max(substring(order_no FROM 5)::int), 0) + 1 AS n FROM orders
     WHERE org_id = $1 AND order_no ~ '^NEW-[0-9]{1,9}$'`,
    [who.orgId],
  );
  const orderNo = `NEW-${String(next!.n).padStart(5, "0")}`;
  const [header] = await query<{ id: string }>(
    `INSERT INTO orders (org_id, order_no, customer_id, order_date, created_by, source_key)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING order_id::text AS id`,
    [who.orgId, orderNo, customer.id, order.order_date, who.userId, sourceKey],
  );

  const items: Order["items"] = [];
  for (const [index, item] of order.items.entries()) {
    // The price is copied from the product, never taken from the caller.
    const [line] = await query<Order["items"][number]>(
      `WITH added AS (
         INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
         SELECT $1, $2, p.product_id, $4, p.list_price FROM products p
         WHERE p.org_id = $1 AND lower(p.name) = lower($3)
         RETURNING product_id, quantity, unit_price)
       SELECT p.name AS product, a.quantity, a.unit_price::float8 AS unit_price
       FROM added a JOIN products p ON p.org_id = $1 AND p.product_id = a.product_id`,
      [who.orgId, header!.id, item.product, item.quantity],
    );
    if (!line) throw new Refused(notFoundProduct(index + 1));
    items.push(line);
  }
  // Same transaction: a rolled-back order leaves no event, a saved one cannot lose it.
  await recordOrderEvents(query, who.orgId, who.userId, [orderNo]);
  const total = Math.round(items.reduce((sum, i) => sum + i.quantity * i.unit_price, 0) * 100) / 100;
  return {
    order_no: orderNo,
    order_date: order.order_date,
    customer: customer.name,
    customer_email: customer.email,
    total,
    items,
  };
}

// Pakistan is ahead of UTC, so its "today" can be UTC's tomorrow.
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
export const today = () => day(0);

/**
 * Saves an order and its lines in one transaction. "refused": nothing was saved,
 * and why. "unclear": it may or may not be there. With a source key, a second
 * save under the same key returns the first order.
 */
export async function saveOrder(
  tenant: Tenant,
  order: NewOrder,
  sourceKey: string | null = null,
): Promise<{ order: Order } | { refused: string } | { unclear: true }> {
  let refusal = "";
  const saved = await withDatabase(
    tenant,
    (query) =>
      insertOrder(query, tenant, order, sourceKey).catch((error) => {
        if (error instanceof Refused) refusal = error.message;
        throw error;
      }),
    "write",
  );
  if (refusal) return { refused: refusal };
  // Only a queue send. Delivery happens later, so a slow client never delays this call.
  await publishPending(tenant, tenant.requestId);
  return saved ? { order: saved } : { unclear: true };
}

type Filters = { from: string | null; to: string | null; customer: string | null; product: string | null };

/** One page of orders, newest first. */
export async function readOrders(
  query: Query,
  orgId: string,
  { from, to, customer, product }: Filters,
  after: z.infer<typeof Position> | null,
  limit: number,
): Promise<{ orders: Order[]; nextCursor: string | null }> {
  const rows = await query<Order & { id: string }>(PAGE, [
    orgId,
    from,
    to,
    customer,
    product,
    after?.[0] ?? null,
    after?.[1] ?? null,
    limit + 1, // one extra shows whether another page exists
  ]);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor = rows.length > limit && last ? encodeCursor([last.order_date, last.id]) : null;
  return { orders: page.map(({ id: _, ...order }) => order), nextCursor };
}

export function registerOrderTools(server: McpServer, tenant: Tenant, who: Identity): void {
  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders",
      description:
        "Show individual orders in a table screen. Use when the user asks to see, list or find particular orders. Lists your company's orders one page at a time, newest first, with their items and totals in PKR. Filter by date range, customer or product. If the reply has nextCursor there are more: call again with that cursor and the same filters. For totals and rankings use get_sales_summary instead of adding up pages. The user can read the rows in the table, so do not repeat them all in your reply.",
      inputSchema: z.object({
        from: optionalDate.describe("First order date to include, YYYY-MM-DD"),
        to: optionalDate.describe("Last order date to include, YYYY-MM-DD"),
        customer: optionalName.describe("The customer's exact name or email"),
        product: optionalName.describe("The exact product name"),
        limit: z.number().int().min(1).max(25).default(10).describe("Orders per page"),
        cursor: z.string().max(100).optional().describe("nextCursor from the previous page"),
      }),
      outputSchema: OrderList,
      annotations: READ_ONLY,
      _meta: { ui: { resourceUri: SCREENS.ordersTable.uri } },
    },
    async ({ from, to, customer, product, limit, cursor }) => {
      const after = cursor ? decodeCursor(cursor) : undefined;
      if (after === null) return failed("That cursor is not valid. Call list_orders again without a cursor.");
      const filters = { from: from || null, to: to || null, customer: customer || null, product: product || null };
      const found = await withDatabase(tenant, (query) => readOrders(query, who.orgId, filters, after ?? null, limit));
      if (!found) return failed(UNAVAILABLE);
      const { orders, nextCursor } = found;
      return {
        content: [
          text(
            `${orders.length} order(s), amounts in PKR.`,
            ...(orders.length ? orders.map(orderLine) : ["- no orders match"]),
            nextCursor ? `More orders: call again with cursor ${nextCursor}` : "That is the last page.",
          ),
        ],
        structuredContent: { orders, nextCursor, currency: "PKR" as const },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Record a new order",
      description:
        "Record a new order for one of your company's existing customers. This writes to the sales database, so first confirm the customer, products and quantities with the user. Prices come from the product list: you cannot set them. Calling it twice records two orders, so after an unclear reply check list_orders before trying again. It cannot add customers or products, or change or cancel an order. To build an order over several messages, use add_to_draft. If the user wants to fill in the order themselves, use open_order_form instead.",
      inputSchema: z.object({
        customer: name.describe("The existing customer's exact name or email"),
        order_date: optionalDate.describe("YYYY-MM-DD, today (UTC) if left out. Not in the future"),
        items: z
          .array(
            z.object({
              product: name.describe("The exact product name"),
              quantity: z.number().int().min(1).max(10_000),
            }),
          )
          .min(1)
          .max(20)
          .describe("One entry per product"),
      }),
      outputSchema: SavedOrder,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    limited(tenant, async ({ customer, order_date, items }) => {
      if (new Set(items.map((i) => i.product.toLowerCase())).size !== items.length) {
        return failed("Each product may appear only once. Add the quantities together. Nothing was saved.");
      }
      const date = order_date || today();
      if (date > day(1)) return failed("order_date is in the future. Nothing was saved.");

      const saved = await saveOrder(tenant, { customer, order_date: date, items });
      if ("refused" in saved) return failed(`${saved.refused} Nothing was saved.`);
      if ("unclear" in saved) return failed("The order could not be confirmed. Check list_orders before trying again.");
      return {
        content: [text("Order saved. Amounts in PKR.", orderLine(saved.order))],
        structuredContent: { order: saved.order, currency: "PKR" as const },
      };
    }),
  );
}
