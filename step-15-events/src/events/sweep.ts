// Picks up events whose send to the queue failed, even if the company makes no
// further order. No person is behind this run: it acts as the service itself and
// only moves a company's own outbox rows to the queue.
import { errorCode } from "../db";
import { resolveCompany } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import { publishPending } from "./outbox";

// Each company costs a few connections, and one run has a request limit.
const PER_RUN = 10;

export async function sweepOutbox(env: Env, scheduledTime: number): Promise<void> {
  const count = await env.DB.prepare("SELECT count(*) AS n FROM organization").first<{ n: number }>();
  const pages = Math.max(1, Math.ceil((count?.n ?? 0) / PER_RUN));
  // A different page each run, so every company gets its turn.
  const page = Math.floor(scheduledTime / 300_000) % pages;
  const { results } = await env.DB.prepare("SELECT id FROM organization ORDER BY id LIMIT ? OFFSET ?")
    .bind(PER_RUN, page * PER_RUN)
    .all<{ id: string }>();
  const requestId = `sweep-${crypto.randomUUID()}`;
  console.log("outbox sweep:", JSON.stringify({ actor: "service:outbox-sweep", requestId, companies: results.length }));
  for (const { id } of results) {
    try {
      await publishPending(await resolveCompany(env, id), requestId);
    } catch (error) {
      console.error("outbox sweep failed:", tenantKey({ orgId: id }), errorCode(error));
    }
  }
}
