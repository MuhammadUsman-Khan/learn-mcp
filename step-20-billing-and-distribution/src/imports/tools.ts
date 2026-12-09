// bulk_import_orders answers at once; the queue does the work. get_import_status
// reads how far it got from Neon.
import { charge, shareOf } from "../billing/meter";
import { planOf, UNITS_PER_IMPORT_ROW, type Plan } from "../billing/plans";
import { span } from "../observe";
import { ConfirmationToken, needsConfirmation } from "../confirm";
import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { isAdmin } from "../identity";
import { failed, READ_ONLY, text, UNAVAILABLE, withDatabase } from "../reply";
import type { Tenant } from "../tenant/context";
import { envelopeOf } from "../tenant/keys";
import { limited } from "../tenant/user-state";
import { HEADER, MAX_BYTES, MAX_ROWS, parseCsv } from "./csv";
import { BATCH_ROWS, type ImportMessage } from "./message";

// Messages are kept for a day on the free plan, so an older unfinished import cannot finish.
const STALLED_AFTER_HOURS = 24;
const SHOWN_FAILURES = 10;

const Started = z.object({ importId: z.string(), totalRows: z.number() });

const Status = z.object({
  importId: z.string(),
  state: z.enum(["running", "finished", "refused", "send_failed", "stalled"]),
  finished: z.boolean().describe("True when nothing more will happen to this import"),
  totalRows: z.number(),
  rowsDone: z.number(),
  rowsFailed: z.number(),
  rowsNotProcessed: z.number(),
  reason: z.string().nullable(),
  failureReasons: z.array(z.object({ reason: z.string(), rows: z.number() })),
  firstFailures: z.array(z.object({ row: z.number(), reason: z.string() })),
});
type Status = z.infer<typeof Status>;

type Found = {
  import_id: string;
  total: number;
  status: "running" | "refused" | "send_failed";
  reason: string | null;
  stale: boolean;
  done: number;
  failed: number;
};

/** The caller's own import, by ID or the latest. Null: the database failed. */
export async function latestImport(tenant: Tenant, importId: string | null): Promise<{ status: Status | null } | null> {
  const found = await withDatabase(tenant, async (query) => {
    // Only the caller's own: a colleague's id answers like one that does not exist.
    const [header] = await query<Found>(
      `SELECT i.import_id::text AS import_id, i.total, i.status, i.reason,
         i.created_at < now() - make_interval(hours => $4) AS stale,
         (SELECT count(*)::int FROM import_rows r
           WHERE r.org_id = $1 AND r.import_id = i.import_id AND r.status = 'done') AS done,
         (SELECT count(*)::int FROM import_rows r
           WHERE r.org_id = $1 AND r.import_id = i.import_id AND r.status = 'failed') AS failed
       FROM imports i
       WHERE i.org_id = $1 AND i.user_id = $2 AND ($3::uuid IS NULL OR i.import_id = $3)
       ORDER BY i.created_at DESC LIMIT 1`,
      [tenant.orgId, tenant.userId, importId, STALLED_AFTER_HOURS],
    );
    if (!header) return { header: null, reasons: [], first: [] };
    const reasons = await query<{ reason: string; rows: number }>(
      `SELECT reason, count(*)::int AS rows FROM import_rows
       WHERE org_id = $1 AND import_id = $2 AND status = 'failed'
       GROUP BY reason ORDER BY rows DESC, reason LIMIT 10`,
      [tenant.orgId, header.import_id],
    );
    const first = await query<{ row: number; reason: string }>(
      `SELECT n AS row, reason FROM import_rows
       WHERE org_id = $1 AND import_id = $2 AND status = 'failed' ORDER BY n LIMIT $3`,
      [tenant.orgId, header.import_id, SHOWN_FAILURES],
    );
    return { header, reasons, first };
  });
  if (!found) return null;
  const { header, reasons, first } = found;
  if (!header) return { status: null };

  const left = header.total - header.done - header.failed;
  const state: Status["state"] =
    header.status !== "running" ? header.status : left === 0 ? "finished" : header.stale ? "stalled" : "running";
  const status: Status = {
    importId: header.import_id,
    state,
    finished: state !== "running",
    totalRows: header.total,
    rowsDone: header.done,
    rowsFailed: header.failed,
    rowsNotProcessed: left,
    reason: header.reason,
    failureReasons: reasons,
    firstFailures: first,
  };
  return { status };
}

export function registerImportTools(server: McpServer, tenant: Tenant, queue: Queue<ImportMessage>): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from CSV",
      description: `Record many orders from CSV text, in the background. Company admins only. The first line must be exactly ${HEADER.join(",")} and each following line is one order of one product: an existing customer's exact name or email, a date as YYYY-MM-DD, an exact product name and a whole quantity. At most ${MAX_ROWS} rows and ${MAX_BYTES / 1024} KB per call. Prices come from the product list. The user must confirm. Pass the user's rows unchanged: do not correct or drop any, because bad rows are reported. It returns an import ID at once, before the orders exist: check get_import_status. Calling it again with the same rows records them again.`,
      inputSchema: z.object({
        csv: z.string().min(1).max(MAX_BYTES).describe("The whole CSV, header line first"),
        confirmation_token: ConfirmationToken,
      }),
      outputSchema: Started,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    limited(tenant, async ({ csv, confirmation_token }, extra: ServerContext) => {
      if (!isAdmin(tenant.role)) {
        return failed(
          "403 Forbidden: only a company admin can bulk import orders. Ask your company admin. Nothing was imported.",
        );
      }
      const parsed = parseCsv(csv);
      if ("refused" in parsed) return failed(`${parsed.refused} Nothing was imported.`);
      const { rows } = parsed;
      const units = rows.length * UNITS_PER_IMPORT_ROW;
      let plan: Plan;
      try {
        plan = await planOf(tenant.orgId);
      } catch {
        return failed(`${UNAVAILABLE} Nothing was imported.`);
      }
      const ask = await needsConfirmation(tenant, extra, {
        tool: "bulk_import_orders",
        args: { csv },
        summary: `This records ${rows.length} order(s) from the CSV. Recorded orders cannot be removed. ${shareOf(units, plan)}`,
        word: "IMPORT",
        token: confirmation_token,
      });
      if (ask) return ask;
      // Confirmed above, so this only counts.
      const over = await charge(tenant, units);
      if (over) return over;
      const importId = crypto.randomUUID();
      // The record first, so the consumer always finds it.
      const created = await withDatabase(
        tenant,
        (query) =>
          query("INSERT INTO imports (org_id, import_id, user_id, total, plan) VALUES ($1, $2, $3, $4, $5)", [
            tenant.orgId,
            importId,
            tenant.userId,
            rows.length,
            plan.plan,
          ]),
        "write",
      );
      if (!created) return failed(`${UNAVAILABLE} Nothing was imported.`);

      const envelope = envelopeOf(tenant);
      const messages = Array.from({ length: Math.ceil(rows.length / BATCH_ROWS) }, (_, i) => ({
        body: { envelope, importId, rows: rows.slice(i * BATCH_ROWS, (i + 1) * BATCH_ROWS) },
      }));
      try {
        await span("queue.send imports", { messages: messages.length }, () => queue.sendBatch(messages));
      } catch (error) {
        console.error("queue send failed:", (error as Error).name);
        // Marked, so that anything that did get through writes nothing more.
        await withDatabase(
          tenant,
          (query) =>
            query("UPDATE imports SET status = 'send_failed', reason = $3 WHERE org_id = $1 AND import_id = $2", [
              tenant.orgId,
              importId,
              "The rows could not be queued.",
            ]),
          "write",
        );
        return failed(`The rows could not be queued. Check get_import_status for ${importId} before trying again.`);
      }
      return {
        content: [
          text(
            `Import ${importId} started: ${rows.length} row(s) queued. No orders are confirmed yet.`,
            "Call get_import_status with this import ID to see the result.",
          ),
        ],
        structuredContent: { importId, totalRows: rows.length },
      };
    }),
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check a bulk import",
      description:
        "Show how far one of your own bulk imports got: rows done, rows failed with reasons, and whether it is finished. Without import_id it shows your latest import. Row numbers count the CSV's lines below the header, skipping blank ones. If it is still running, tell the user and check again after a few seconds or when they ask, not over and over. Failed rows can be corrected and imported on their own: never resend rows that are done.",
      inputSchema: z.object({
        import_id: z.union([z.uuid(), z.literal("")]).optional().describe("The ID bulk_import_orders returned"),
      }),
      outputSchema: Status,
      annotations: READ_ONLY,
    },
    async ({ import_id }) => {
      const found = await latestImport(tenant, import_id || null);
      if (!found) return failed(UNAVAILABLE);
      const { status } = found;
      if (!status) return failed("No import of yours was found. bulk_import_orders returns the import ID.");
      const { state, rowsDone, rowsFailed, rowsNotProcessed, failureReasons: reasons, firstFailures: first } = status;
      const more = rowsFailed - first.length;
      return {
        content: [
          text(
            `Import ${status.importId}: ${state}. ${rowsDone} of ${status.totalRows} row(s) done, ${rowsFailed} failed, ${rowsNotProcessed} not processed.`,
            ...(status.reason ? [status.reason] : []),
            ...(state === "stalled" ? ["It will not finish. Check list_orders before importing the missing rows again."] : []),
            ...reasons.map((r) => `- ${r.rows} row(s): ${r.reason}`),
            ...first.map((f) => `- row ${f.row}: ${f.reason}`),
            ...(more > 0 ? [`- and ${more} more failed row(s)`] : []),
          ),
        ],
        structuredContent: status,
      };
    },
  );
}
