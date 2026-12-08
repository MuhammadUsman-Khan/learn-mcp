// The transactional outbox: writing events with the change, reading them back,
// and handing them to the queue afterwards.
import { span } from "../observe";
import { env } from "cloudflare:workers";
import { errorCode, forTenant, type Query, type TenantContext } from "../db";
import { tenantKey } from "../tenant/keys";
import type { EventMessage } from "./message";
import type { EventName, Occurrence } from "./types";

// $1 company, $2 who made the orders, $3 order numbers.
const ORDERS = `INSERT INTO event_outbox (org_id, event_id, seq, name, dedupe_key, user_id, data)
  SELECT $1, gen_random_uuid(),
    (SELECT coalesce(max(seq), 0) FROM event_outbox WHERE org_id = $1) + row_number() OVER (ORDER BY o.order_id),
    'order.created', 'order:' || o.order_no, $2,
    jsonb_build_object('order_id', o.order_no, 'customer', c.name, 'currency', 'PKR', 'total',
      (SELECT round(sum(i.quantity * i.unit_price), 2)::float8 FROM order_items i
       WHERE i.org_id = $1 AND i.order_id = o.order_id))
  FROM orders o
  JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
  WHERE o.org_id = $1 AND o.order_no = ANY($3::text[])
    AND NOT EXISTS (SELECT 1 FROM event_outbox e WHERE e.org_id = $1 AND e.dedupe_key = 'order:' || o.order_no)`;

// The months those orders fall in, where the total is now at or over the threshold.
const THRESHOLDS = `WITH months AS (
    SELECT DISTINCT date_trunc('month', order_date)::date AS start FROM orders
    WHERE org_id = $1 AND order_no = ANY($3::text[])
  ), totals AS (
    SELECT to_char(m.start, 'YYYY-MM') AS month, round(sum(i.quantity * i.unit_price), 2) AS total
    FROM months m
    JOIN orders o ON o.org_id = $1 AND o.order_date >= m.start AND o.order_date < m.start + interval '1 month'
    JOIN order_items i ON i.org_id = $1 AND i.order_id = o.order_id
    GROUP BY m.start
  ), reached AS (
    SELECT t.month, t.total, s.sales_threshold AS threshold,
      'threshold:' || t.month || ':' || s.sales_threshold AS key
    FROM totals t JOIN company_settings s ON s.org_id = $1
    WHERE s.sales_threshold > 0 AND t.total >= s.sales_threshold
  )
  INSERT INTO event_outbox (org_id, event_id, seq, name, dedupe_key, user_id, data)
  SELECT $1, gen_random_uuid(),
    (SELECT coalesce(max(seq), 0) FROM event_outbox WHERE org_id = $1) + row_number() OVER (ORDER BY month),
    'sales.threshold_reached', key, $2,
    jsonb_build_object('month', month, 'total', total::float8, 'threshold', threshold::float8, 'currency', 'PKR')
  FROM reached r
  WHERE NOT EXISTS (SELECT 1 FROM event_outbox e WHERE e.org_id = $1 AND e.dedupe_key = r.key)`;

/**
 * Call inside the transaction that saved the orders, which must already hold the
 * company's advisory lock (so seq follows commit order).
 */
export async function recordOrderEvents(query: Query, orgId: string, userId: string, orderNos: string[]) {
  if (!orderNos.length) return;
  await query(ORDERS, [orgId, userId, orderNos]);
  await query(THRESHOLDS, [orgId, userId, orderNos]);
}

type Row = { event_id: string; seq: string; name: EventName; data: Record<string, unknown>; occurred_at: string };
const COLUMNS = `event_id, seq::text AS seq, name, data,
  to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at`;

const occurrenceOf = (r: Row): Occurrence => ({
  eventId: r.event_id,
  name: r.name,
  timestamp: r.occurred_at,
  data: r.data,
});

/** One event of this company, or null. Another company's ID finds nothing. */
export async function findEvent(query: Query, orgId: string, eventId: string): Promise<Occurrence | null> {
  const [row] = await query<Row>(`SELECT ${COLUMNS} FROM event_outbox WHERE org_id = $1 AND event_id = $2`, [
    orgId,
    eventId,
  ]);
  return row ? occurrenceOf(row) : null;
}

export async function latestSeq(query: Query, orgId: string): Promise<number> {
  const [row] = await query<{ seq: string }>(
    "SELECT coalesce(max(seq), 0)::text AS seq FROM event_outbox WHERE org_id = $1",
    [orgId],
  );
  return Number(row!.seq);
}

/** Oldest first, after a position. */
export async function eventsAfter(query: Query, orgId: string, name: EventName, after: number, since: string | null, limit: number) {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM event_outbox
     WHERE org_id = $1 AND name = $2 AND seq > $3 AND ($4::timestamptz IS NULL OR occurred_at >= $4::timestamptz)
     ORDER BY event_outbox.seq LIMIT $5`,
    [orgId, name, after, since, limit],
  );
  return rows.map((r) => ({ seq: Number(r.seq), event: occurrenceOf(r) }));
}

/** Newest first. */
export async function recentEvents(query: Query, orgId: string, names: EventName[], limit: number) {
  const rows = await query<Row>(
    `SELECT ${COLUMNS} FROM event_outbox WHERE org_id = $1 AND name = ANY($2::text[])
     ORDER BY event_outbox.seq DESC LIMIT $3`,
    [orgId, names, limit],
  );
  return rows.map(occurrenceOf);
}

/**
 * Sends whatever the company's outbox still holds to the queue, then marks it.
 * A crash between the two sends an event twice, which the consumer ignores. A
 * failure here never fails the caller: the rows stay for the next try.
 */
export async function publishPending(company: TenantContext, requestId: string): Promise<void> {
  try {
    await forTenant(
      company,
      async (query) => {
        const rows = await query<{ event_id: string; user_id: string }>(
          `SELECT event_id, user_id FROM event_outbox WHERE org_id = $1 AND published_at IS NULL
           ORDER BY seq LIMIT 100`,
          [company.orgId],
        );
        if (!rows.length) return;
        await span("queue.send events", { messages: rows.length }, () =>
          env.EVENTS.sendBatch(
            rows.map((r) => ({
              body: {
                kind: "fanout",
                envelope: { orgId: company.orgId, userId: r.user_id, requestId },
                eventId: r.event_id,
              } satisfies EventMessage,
            })),
          ),
        );
        await query("UPDATE event_outbox SET published_at = now() WHERE org_id = $1 AND event_id = ANY($2::uuid[])", [
          company.orgId,
          rows.map((r) => r.event_id),
        ]);
      },
      "write",
    );
  } catch (error) {
    console.error("event publish failed, kept in the outbox:", tenantKey(company), errorCode(error));
  }
}
