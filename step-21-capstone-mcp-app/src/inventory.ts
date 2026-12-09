// The business rules and fixed SQL of Stockroom Inventory. Every statement is
// written here, takes the company as a parameter ($1, from the verified token)
// and also runs under row-level security. No tool passes SQL in.
import type { Query } from "./db";
import { forTenant } from "./db";
import type { Tenant } from "./tenant/context";

export class Refused extends Error {}

type Row = Record<string, unknown>;
type PoHead = {
  po_no: string; status: string; supplier: string; note: string; created_at: string; approved_at: string | null;
  received_at: string | null; total: number; line_count: number; po_id: string;
};

// What is on hand is the sum of the ledger, never a stored number.
const STOCK = `
  SELECT p.sku, p.name, p.unit, p.reorder_point, p.reorder_qty,
         coalesce(m.on_hand, 0)::int AS on_hand,
         coalesce(o.on_order, 0)::int AS on_order,
         CASE WHEN coalesce(m.on_hand, 0) <= 0 THEN 'out'
              WHEN coalesce(m.on_hand, 0) + coalesce(o.on_order, 0) <= p.reorder_point THEN 'low'
              ELSE 'ok' END AS status,
         s.name AS supplier, s.lead_time_days, sp.unit_cost::float8 AS unit_cost
  FROM products p
  LEFT JOIN (SELECT product_id, sum(delta) AS on_hand FROM stock_movements
             WHERE org_id = $1 GROUP BY product_id) m ON m.product_id = p.product_id
  LEFT JOIN (SELECT l.product_id, sum(l.quantity) AS on_order
             FROM purchase_order_lines l
             JOIN purchase_orders po ON po.org_id = l.org_id AND po.po_id = l.po_id
             WHERE l.org_id = $1 AND po.status IN ('pending_approval', 'approved')
             GROUP BY l.product_id) o ON o.product_id = p.product_id
  LEFT JOIN LATERAL (SELECT x.supplier_id, x.unit_cost FROM supplier_products x
                     WHERE x.org_id = $1 AND x.product_id = p.product_id
                     ORDER BY x.preferred DESC, x.unit_cost, x.supplier_id LIMIT 1) sp ON true
  LEFT JOIN suppliers s ON s.org_id = $1 AND s.supplier_id = sp.supplier_id
  WHERE p.org_id = $1 AND p.active`;

export type StockFilter = { search?: string; status?: "ok" | "low" | "out" | "attention"; cursor?: string; limit: number };

/** One page of products by SKU. strpos takes the search as plain text, so % and _ mean nothing. */
export async function stockRows(query: Query, orgId: string, f: StockFilter) {
  const rows = await query<Row>(
    `SELECT * FROM (${STOCK}) t
     WHERE ($2 = '' OR strpos(lower(t.name), lower($2)) > 0 OR strpos(lower(t.sku), lower($2)) > 0)
       AND ($3 = '' OR t.status = $3 OR ($3 = 'attention' AND t.status <> 'ok'))
       AND ($4 = '' OR t.sku > $4)
     ORDER BY t.sku LIMIT $5`,
    [orgId, f.search ?? "", f.status ?? "", f.cursor ?? "", f.limit + 1],
  );
  const items = rows.slice(0, f.limit);
  return { items, nextCursor: rows.length > f.limit ? String(items[items.length - 1]!.sku) : null };
}

/** A product by exact SKU or exact name. Refuses unknown or ambiguous input with a helpful message. */
export async function findProduct(query: Query, orgId: string, wanted: string) {
  const rows = await query<{ product_id: string; sku: string; name: string }>(
    `SELECT product_id, sku, name FROM products
     WHERE org_id = $1 AND active AND (lower(sku) = lower($2) OR lower(name) = lower($2)) LIMIT 2`,
    [orgId, wanted],
  );
  if (!rows.length) throw new Refused(`No product with the SKU or name "${wanted}". Use list_stock to find the exact SKU.`);
  if (rows.length > 1) throw new Refused(`"${wanted}" matches more than one product. Use the SKU.`);
  return rows[0]!;
}

export async function findSupplier(query: Query, orgId: string, wanted: string) {
  const rows = await query<{ supplier_id: string; name: string }>(
    "SELECT supplier_id, name FROM suppliers WHERE org_id = $1 AND lower(name) = lower($2)",
    [orgId, wanted],
  );
  if (!rows.length) throw new Refused(`No supplier named "${wanted}". Use list_suppliers to see the exact names.`);
  return rows[0]!;
}

export const currencyOf = async (query: Query, orgId: string) =>
  (await query<{ currency: string }>("SELECT currency FROM company_settings WHERE org_id = $1", [orgId]))[0]?.currency ?? "USD";

/** Low or out products that have a supplier, grouped by supplier, in whole reorder quantities. */
export async function suggestReorders(query: Query, orgId: string) {
  const rows = await query<Row>(
    `SELECT * FROM (${STOCK}) t WHERE t.status <> 'ok' AND t.supplier IS NOT NULL ORDER BY t.supplier, t.sku`,
    [orgId],
  );
  const bySupplier = new Map<string, { supplier: string; lead_time_days: number; lines: Row[]; total: number }>();
  for (const r of rows) {
    const available = Number(r.on_hand) + Number(r.on_order);
    // Enough whole reorder quantities to get above the reorder point.
    const packs = Math.max(1, Math.ceil((Number(r.reorder_point) + 1 - available) / Number(r.reorder_qty)));
    const quantity = packs * Number(r.reorder_qty);
    const group = bySupplier.get(String(r.supplier)) ?? {
      supplier: String(r.supplier), lead_time_days: Number(r.lead_time_days), lines: [], total: 0,
    };
    group.lines.push({
      sku: r.sku, name: r.name, quantity, unit_cost: r.unit_cost, on_hand: r.on_hand, on_order: r.on_order,
      reorder_point: r.reorder_point,
    });
    group.total += quantity * Number(r.unit_cost);
    bySupplier.set(group.supplier, group);
  }
  return [...bySupplier.values()].map((g) => ({ ...g, total: Math.round(g.total * 100) / 100 }));
}

const PO_HEAD = `
  SELECT po.po_no, po.status, s.name AS supplier, po.note, po.created_at::text AS created_at,
         po.approved_at::text AS approved_at, po.received_at::text AS received_at,
         coalesce((SELECT sum(l.quantity * l.unit_cost) FROM purchase_order_lines l
                   WHERE l.org_id = $1 AND l.po_id = po.po_id), 0)::float8 AS total,
         (SELECT count(*) FROM purchase_order_lines l WHERE l.org_id = $1 AND l.po_id = po.po_id)::int AS line_count,
         po.po_id
  FROM purchase_orders po JOIN suppliers s ON s.org_id = $1 AND s.supplier_id = po.supplier_id
  WHERE po.org_id = $1`;

export async function getPurchaseOrder(query: Query, orgId: string, poNo: string) {
  const [head] = await query<PoHead & Row>(`${PO_HEAD} AND po.po_no = $2`, [orgId, poNo.toUpperCase()]);
  if (!head) return null;
  const lines = await query<Row>(
    `SELECT p.sku, p.name, l.quantity, l.unit_cost::float8 AS unit_cost
     FROM purchase_order_lines l JOIN products p ON p.org_id = $1 AND p.product_id = l.product_id
     WHERE l.org_id = $1 AND l.po_id = $2 ORDER BY p.sku`,
    [orgId, head.po_id],
  );
  const { po_id: _id, line_count: _n, ...rest } = head;
  return { ...rest, lines, currency: await currencyOf(query, orgId) };
}

export async function listPurchaseOrders(
  query: Query,
  orgId: string,
  f: { status?: string; open?: boolean; cursor?: string; limit: number },
) {
  const rows = await query<PoHead & Row>(
    `SELECT * FROM (${PO_HEAD}) t
     WHERE ($2 = '' OR t.status = $2)
       AND (NOT $3::boolean OR t.status IN ('pending_approval', 'approved'))
       AND ($4::int IS NULL OR substr(t.po_no, 4)::int < $4::int)
     ORDER BY substr(t.po_no, 4)::int DESC LIMIT $5`,
    [orgId, f.status ?? "", f.open ?? false, f.cursor ? Number(f.cursor) : null, f.limit + 1],
  );
  const currency = await currencyOf(query, orgId);
  const page = rows.slice(0, f.limit).map(({ po_id: _id, ...r }) => ({ ...r, currency }));
  return { orders: page, nextCursor: rows.length > f.limit ? String(Number(String(page[page.length - 1]!.po_no).slice(3))) : null };
}

export type PoRequest = { supplier: string; lines: { sku: string; quantity: number }[]; note: string };

/**
 * Saves a purchase order waiting for approval. The same source key never makes a
 * second one, so a retried draft or form is safe. Returns { created: false } for a repeat.
 */
export async function savePurchaseOrder(tenant: Tenant, request: PoRequest, sourceKey: string | null) {
  const run = () =>
    forTenant(
      tenant,
      async (query) => {
        // One order number at a time per company.
        await query("SELECT pg_advisory_xact_lock(hashtext($1))", [`po:${tenant.orgId}`]);
        if (sourceKey) {
          const [seen] = await query<{ po_no: string }>(
            "SELECT po_no FROM purchase_orders WHERE org_id = $1 AND source_key = $2",
            [tenant.orgId, sourceKey],
          );
          if (seen) return { created: false, po_no: seen.po_no };
        }
        const supplier = await findSupplier(query, tenant.orgId, request.supplier);
        const resolved: { product_id: string; unit_cost: number; quantity: number }[] = [];
        for (const line of request.lines) {
          const product = await findProduct(query, tenant.orgId, line.sku);
          const [cost] = await query<{ unit_cost: number }>(
            "SELECT unit_cost::float8 AS unit_cost FROM supplier_products WHERE org_id = $1 AND supplier_id = $2 AND product_id = $3",
            [tenant.orgId, supplier.supplier_id, product.product_id],
          );
          if (!cost) throw new Refused(`${supplier.name} does not supply ${product.sku}. Choose that product's own supplier.`);
          if (resolved.some((r) => r.product_id === product.product_id)) {
            throw new Refused(`${product.sku} is listed twice. Give each product once.`);
          }
          resolved.push({ product_id: product.product_id, unit_cost: cost.unit_cost, quantity: line.quantity });
        }
        const [{ next }] = await query<{ next: number }>(
          "SELECT coalesce(max(substr(po_no, 4)::int), 1000) + 1 AS next FROM purchase_orders WHERE org_id = $1",
          [tenant.orgId],
        ) as [{ next: number }];
        const poNo = `PO-${next}`;
        const [po] = await query<{ po_id: string }>(
          `INSERT INTO purchase_orders (org_id, po_no, supplier_id, note, created_by, source_key)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING po_id`,
          [tenant.orgId, poNo, supplier.supplier_id, request.note, tenant.userId, sourceKey],
        );
        for (const r of resolved) {
          await query(
            "INSERT INTO purchase_order_lines (org_id, po_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4, $5)",
            [tenant.orgId, po!.po_id, r.product_id, r.quantity, r.unit_cost],
          );
        }
        return { created: true, po_no: poNo };
      },
      "write",
    );
  const done = await run();
  const order = await forTenant(tenant, (query) => getPurchaseOrder(query, tenant.orgId, done.po_no));
  return { created: done.created, order: order! };
}

/** Moves an order along. The status in the WHERE keeps a repeat or a race from acting twice. */
export async function setStatus(
  tenant: Tenant,
  poNo: string,
  change: "approve" | "cancel" | "receive",
  maxWithoutManager?: { isManager: boolean; limit: number },
) {
  return forTenant(
    tenant,
    async (query) => {
      const order = await getPurchaseOrder(query, tenant.orgId, poNo);
      if (!order) throw new Refused(`No purchase order ${poNo}. Use list_purchase_orders.`);
      const from = { approve: ["pending_approval"], cancel: ["pending_approval", "approved"], receive: ["approved"] }[change];
      if (!from.includes(String(order.status))) {
        throw new Refused(`${order.po_no} is ${order.status}, so it cannot be ${{ approve: "approved", cancel: "cancelled", receive: "received" }[change]}.`);
      }
      if (change === "approve" && maxWithoutManager && !maxWithoutManager.isManager && Number(order.total) > maxWithoutManager.limit) {
        throw new Refused(
          `403 Forbidden: ${order.po_no} is worth ${order.total}, above the ${maxWithoutManager.limit} that staff may approve. A manager must approve it.`,
        );
      }
      if (change === "approve") {
        await query(
          "UPDATE purchase_orders SET status = 'approved', approved_by = $3, approved_at = now() WHERE org_id = $1 AND po_no = $2 AND status = 'pending_approval'",
          [tenant.orgId, order.po_no, tenant.userId],
        );
      } else if (change === "cancel") {
        await query(
          "UPDATE purchase_orders SET status = 'cancelled' WHERE org_id = $1 AND po_no = $2 AND status IN ('pending_approval', 'approved')",
          [tenant.orgId, order.po_no],
        );
      } else {
        await query(
          "UPDATE purchase_orders SET status = 'received', received_at = now() WHERE org_id = $1 AND po_no = $2 AND status = 'approved'",
          [tenant.orgId, order.po_no],
        );
        // In the same transaction: the order cannot be received without the stock arriving.
        await query(
          `INSERT INTO stock_movements (org_id, product_id, delta, reason, po_id, created_by)
           SELECT l.org_id, l.product_id, l.quantity, 'received', l.po_id, $3
           FROM purchase_order_lines l JOIN purchase_orders po ON po.org_id = l.org_id AND po.po_id = l.po_id
           WHERE l.org_id = $1 AND po.po_no = $2`,
          [tenant.orgId, order.po_no, tenant.userId],
        );
      }
      return getPurchaseOrder(query, tenant.orgId, order.po_no);
    },
    "write",
  );
}

/** A stock change by hand. Never takes the count below zero. */
export async function recordMovement(
  tenant: Tenant,
  m: { sku: string; delta: number; reason: "sold" | "adjustment" | "count" | "returned"; note: string },
) {
  return forTenant(
    tenant,
    async (query) => {
      const product = await findProduct(query, tenant.orgId, m.sku);
      await query("SELECT pg_advisory_xact_lock(hashtext($1))", [`stock:${tenant.orgId}:${product.sku}`]);
      const [{ on_hand }] = (await query<{ on_hand: number }>(
        "SELECT coalesce(sum(delta), 0)::int AS on_hand FROM stock_movements WHERE org_id = $1 AND product_id = $2",
        [tenant.orgId, product.product_id],
      )) as [{ on_hand: number }];
      if (on_hand + m.delta < 0) {
        throw new Refused(`${product.sku} has ${on_hand} on hand, so ${m.delta} would take it below zero. Nothing was recorded.`);
      }
      await query(
        "INSERT INTO stock_movements (org_id, product_id, delta, reason, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)",
        [tenant.orgId, product.product_id, m.delta, m.reason, m.note, tenant.userId],
      );
      return { sku: product.sku, name: product.name, delta: m.delta, reason: m.reason, on_hand: on_hand + m.delta };
    },
    "write",
  );
}

/** One product with its suppliers and last five movements, or null. */
export async function productDetail(query: Query, orgId: string, wanted: string) {
  const [found] = await query<{ sku: string }>(
    `SELECT sku FROM products WHERE org_id = $1 AND active AND (lower(sku) = lower($2) OR lower(name) = lower($2)) LIMIT 1`,
    [orgId, wanted],
  );
  if (!found) return null;
  const [product] = await query<Row>(`SELECT * FROM (${STOCK}) t WHERE t.sku = $2`, [orgId, found.sku]);
  const suppliers = await query(
    `SELECT s.name AS supplier, sp.unit_cost::float8 AS unit_cost, s.lead_time_days, sp.preferred
     FROM supplier_products sp
     JOIN suppliers s ON s.org_id = $1 AND s.supplier_id = sp.supplier_id
     JOIN products p ON p.org_id = $1 AND p.product_id = sp.product_id
     WHERE sp.org_id = $1 AND p.sku = $2 ORDER BY sp.preferred DESC, sp.unit_cost`,
    [orgId, found.sku],
  );
  const recent_movements = await query(
    `SELECT m.created_at::text AS at, m.delta, m.reason, m.note FROM stock_movements m
     JOIN products p ON p.org_id = $1 AND p.product_id = m.product_id
     WHERE m.org_id = $1 AND p.sku = $2 ORDER BY m.created_at DESC, m.movement_id LIMIT 5`,
    [orgId, found.sku],
  );
  return { product, suppliers, recent_movements };
}

/** The KPIs over every product, plus the most urgent low-stock items and open orders. */
export async function inventoryDashboard(query: Query, orgId: string) {
  const [kpi] = await query<Row>(
    `SELECT count(*)::int AS products,
            coalesce(sum(on_hand), 0)::int AS units_on_hand,
            coalesce(sum(on_hand * unit_cost), 0)::float8 AS stock_value,
            count(*) FILTER (WHERE status = 'low')::int AS low_stock,
            count(*) FILTER (WHERE status = 'out')::int AS out_of_stock
     FROM (${STOCK}) t`,
    [orgId],
  );
  const low_stock = await query<Row>(
    `SELECT * FROM (${STOCK}) t WHERE t.status <> 'ok' ORDER BY (t.status = 'out') DESC, t.on_hand, t.sku LIMIT 8`,
    [orgId],
  );
  const open = await listPurchaseOrders(query, orgId, { open: true, limit: 8 });
  const [counts] = await query<Row>(
    `SELECT count(*) FILTER (WHERE status IN ('pending_approval', 'approved'))::int AS open_orders,
            count(*) FILTER (WHERE status = 'pending_approval')::int AS pending_approval
     FROM purchase_orders WHERE org_id = $1`,
    [orgId],
  );
  return { currency: await currencyOf(query, orgId), kpis: { ...kpi, ...counts }, low_stock, open_orders: open.orders };
}
