// The background half of a bulk import. Delivery is at least once, so every write
// here is safe to repeat. A message says who asked, not what they may do: before
// each message's rows are written, the person's membership and role are read again.
//
// Which failures retry: a database or D1 that could not be reached, because the
// next try may work. A bad row is recorded as failed, and a malformed message or
// an unknown import is dropped, because trying again would change nothing.
import { z } from "zod";
import { lapsed, planOf, type PlanName } from "../billing/plans";
import { errorCode, forTenant, type Query } from "../db";
import { publishPending, recordOrderEvents } from "../events/outbox";
import { isAdmin } from "../identity";
import { resolveJob, type Job } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import { ImportMessage } from "./message";

const RETRY_SECONDS = 30;
export const PLAN_LAPSED = "The company's plan ended before this import finished, so the rest was not imported.";
export const GAVE_UP = "Could not be saved after several tries. Import this row again.";

type Rows = z.output<typeof ImportMessage>["rows"];

const QUANTITY = "quantity must be a whole number from 1 to 10000";
const Valid = z.object({
  customer: z.string().min(1, "customer is empty").max(120, "customer is too long"),
  order_date: z.iso
    .date("order_date must be a real date as YYYY-MM-DD")
    .refine((d) => d >= "2000-01-01", "order_date is before 2000")
    // Pakistan is ahead of UTC, so its "today" can be UTC's tomorrow.
    .refine((d) => d <= new Date(Date.now() + 86_400_000).toISOString().slice(0, 10), "order_date is in the future"),
  product: z.string().min(1, "product is empty").max(120, "product is too long"),
  quantity: z
    .string()
    .regex(/^\d{1,5}$/, QUANTITY)
    .transform(Number)
    .refine((q) => q >= 1 && q <= 10_000, QUANTITY),
});

/** A good row with its values, or a bad one with only its number and reason. */
const judge = ({ n, ...values }: Rows[number]) => {
  const row = Valid.safeParse(values);
  return row.success ? { n, ...row.data } : { n, reason: row.error.issues[0]!.message };
};

// One statement for the whole message, to spend little CPU and few round trips.
// $1 company, $2 import, $3 rows, $4 source key prefix, $5 who started it.
// Rows already recorded are left out first, so a repeat writes nothing. The price
// comes from the product list.
const SAVE = `WITH input AS (
    SELECT r.* FROM jsonb_to_recordset($3::jsonb)
      AS r(n int, customer text, order_date date, product text, quantity int, reason text)
    WHERE NOT EXISTS (SELECT 1 FROM import_rows d WHERE d.org_id = $1 AND d.import_id = $2::uuid AND d.n = r.n)
  ), judged AS (
    SELECT i.n, i.order_date, i.quantity, c.customer_id, p.product_id, p.list_price,
      coalesce(i.reason, CASE
        WHEN c.matches = 0 THEN 'Customer not found'
        WHEN c.matches > 1 THEN 'Several customers have that name: use the email'
        WHEN p.product_id IS NULL THEN 'Product not found' END) AS why
    FROM input i
    CROSS JOIN LATERAL (
      SELECT count(*) AS matches, min(customer_id) AS customer_id FROM customers
      WHERE org_id = $1 AND (lower(email) = lower(i.customer) OR lower(name) = lower(i.customer))) c
    LEFT JOIN LATERAL (
      SELECT product_id, list_price FROM products
      WHERE org_id = $1 AND lower(name) = lower(i.product) ORDER BY product_id LIMIT 1) p ON true
  ), numbered AS (
    SELECT j.*, last.used + row_number() OVER (ORDER BY j.n) AS number
    FROM judged j
    CROSS JOIN (
      SELECT coalesce(max(substring(order_no FROM 5)::int), 0) AS used FROM orders
      WHERE org_id = $1 AND order_no ~ '^NEW-[0-9]{1,9}$') last
    WHERE j.why IS NULL
  ), made AS (
    INSERT INTO orders (org_id, order_no, customer_id, order_date, created_by, source_key)
    SELECT $1, 'NEW-' || lpad(number::text, greatest(5, length(number::text)), '0'),
      customer_id, order_date, $5, $4::text || n
    FROM numbered
    RETURNING order_id, source_key
  ), lines AS (
    INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
    SELECT $1, m.order_id, j.product_id, j.quantity, j.list_price
    FROM made m JOIN numbered j ON m.source_key = $4::text || j.n
  )
  INSERT INTO import_rows (org_id, import_id, n, status, reason)
  SELECT $1, $2::uuid, n, CASE WHEN why IS NULL THEN 'done' ELSE 'failed' END, why FROM judged`;

// $3 rows: the numbers a message gave up on. A row already done stays done.
const FAIL = `INSERT INTO import_rows (org_id, import_id, n, status, reason)
  SELECT $1, $2::uuid, r.n, 'failed', $4 FROM jsonb_to_recordset($3::jsonb) AS r(n int)
  ON CONFLICT (org_id, import_id, n) DO NOTHING`;

/**
 * The import this message belongs to. Null if this company has no such import
 * started by this person, or if it was stopped.
 */
async function runningImport(query: Query, job: Job, importId: string) {
  // The same lock create_order takes, for the order numbers. It also makes a
  // second delivery of this message wait until the first has committed.
  await query("SELECT pg_advisory_xact_lock(hashtext($1))", [job.orgId]);
  const [found] = await query<{ total: number; recorded: number; plan: PlanName }>(
    `SELECT total, plan, (SELECT count(*)::int FROM import_rows r WHERE r.org_id = $1 AND r.import_id = $2) AS recorded
     FROM imports WHERE org_id = $1 AND import_id = $2 AND user_id = $3 AND status = 'running'`,
    [job.orgId, importId, job.userId],
  );
  return found ?? null;
}

/** Why this person may no longer import, or null if they may. */
const refusalFor = (role: string | null) =>
  role === null
    ? "The person who started this import is no longer a member of the company."
    : isAdmin(role)
      ? null
      : "The person who started this import is no longer a company admin.";

const save = (job: Job, importId: string, rows: Rows, planNow: PlanName) =>
  forTenant(
    job,
    async (query) => {
      const found = await runningImport(query, job, importId);
      if (!found) return "ignored";
      const refusal = refusalFor(job.role) ?? (lapsed(found.plan, planNow) ? PLAN_LAPSED : null);
      if (refusal) {
        // An import that already finished is not rewritten as refused.
        if (found.recorded >= found.total) return "ignored";
        await query("UPDATE imports SET status = 'refused', reason = $3 WHERE org_id = $1 AND import_id = $2", [
          job.orgId,
          importId,
          refusal,
        ]);
        return "refused";
      }
      await query(SAVE, [job.orgId, importId, JSON.stringify(rows.map(judge)), `import:${importId}:`, job.userId]);
      const made = await query<{ order_no: string }>(
        "SELECT order_no FROM orders WHERE org_id = $1 AND source_key LIKE $2 || '%'",
        [job.orgId, `import:${importId}:`],
      );
      await recordOrderEvents(query, job.orgId, job.userId, made.map((o) => o.order_no));
      return "saved";
    },
    "write",
  );

/** For the dead-letter queue. It only records failure, so it needs no role. */
const giveUp = (job: Job, importId: string, rows: Rows) =>
  forTenant(
    job,
    async (query) => {
      if (!(await runningImport(query, job, importId))) return "ignored";
      await query(FAIL, [job.orgId, importId, JSON.stringify(rows.map(({ n }) => ({ n }))), GAVE_UP]);
      return "gave up";
    },
    "write",
  );

export async function consume(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  const dead = batch.queue.endsWith("-dlq");
  // One at a time: each message gets its own check, transaction and acknowledgement.
  for (const message of batch.messages) {
    const parsed = ImportMessage.safeParse(message.body);
    if (!parsed.success) {
      console.error("import message dropped: not the expected shape", message.id);
      message.ack();
      continue;
    }
    const { envelope, importId, rows } = parsed.data;
    const where = JSON.stringify({
      org: tenantKey(envelope),
      requestId: envelope.requestId,
      importId,
      attempt: message.attempts,
    });
    try {
      // Read for this message, right before its write.
      const job = await resolveJob(env, envelope);
      // The plan too is read now, not when the import was asked for.
      const outcome = dead
        ? await giveUp(job, importId, rows)
        : await save(job, importId, rows, (await planOf(job.orgId)).plan);
      console.log("import message:", where, outcome);
      if (outcome === "saved") await publishPending(job, envelope.requestId);
      message.ack();
    } catch (error) {
      // The SQLSTATE only: a database message can quote row values.
      console.error("import message will retry:", where, errorCode(error));
      message.retry({ delaySeconds: RETRY_SECONDS });
    }
  }
}
