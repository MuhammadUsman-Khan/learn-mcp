// The background half of events. Delivery is at least once, so a message can come
// twice: each subscription remembers what it has had. A message says who and what,
// not what they may do: membership and role are read again right before sending.
import { span } from "../observe";
import { errorCode, forTenant } from "../db";
import { resolveJob, type Job } from "../tenant/context";
import { tenantKey } from "../tenant/keys";
import { userStateOf } from "../tenant/user-state";
import { EventMessage } from "./message";
import { findEvent } from "./outbox";
import { matches, mayReceive, type Occurrence } from "./types";
import { post } from "./webhook";

type Deliver = Extract<EventMessage, { kind: "deliver" }>;

/** 10s, 40s, 2.7min, 10.7min: about 14 minutes in all, then the dead-letter queue. */
export const retryDelay = (attempts: number) => 10 * 4 ** (attempts - 1);

const eventOf = (job: Job, eventId: string) => forTenant(job, (query) => findEvent(query, job.orgId, eventId));

/** One message per matching subscription of a current member of the company. */
async function fanOut(env: Env, { envelope, eventId }: Extract<EventMessage, { kind: "fanout" }>): Promise<string> {
  const job = await resolveJob(env, envelope);
  const event = await eventOf(job, eventId);
  if (!event) return "no such event";
  // The company's members now, so a removed person's object is never even asked.
  const { results } = await env.DB.prepare("SELECT userId, role FROM member WHERE organizationId = ?")
    .bind(envelope.orgId)
    .all<{ userId: string; role: string }>();
  const out: { body: Deliver }[] = [];
  for (const { userId, role } of results) {
    if (!mayReceive(role, event.name)) continue;
    const who = { orgId: envelope.orgId, userId };
    for (const sub of await userStateOf(who).subscriptionsFor(event.name)) {
      if (!matches(JSON.parse(sub.args), event)) continue;
      const to = { ...who, requestId: envelope.requestId };
      out.push({ body: { kind: "deliver", envelope: to, eventId, subscriptionId: sub.id } });
    }
  }
  for (let i = 0; i < out.length; i += 100) {
    const batch = out.slice(i, i + 100);
    await span("queue.send events", { messages: batch.length }, () => env.EVENTS.sendBatch(batch));
  }
  return `${out.length} deliveries`;
}

const thresholdOf = (event: Occurrence) =>
  event.name === "sales.threshold_reached"
    ? { month: String(event.data.month), threshold: Number(event.data.threshold) }
    : null;

/** "retry", or what happened. */
async function deliver(env: Env, { envelope, eventId, subscriptionId }: Deliver): Promise<string> {
  const state = userStateOf(envelope);
  const sub = await state.subscription(subscriptionId);
  if (!sub) return "no subscription";

  // Authority now, not when they subscribed or when the order was made.
  const job = await resolveJob(env, envelope);
  const member = await env.DB.prepare("SELECT id FROM member WHERE userId = ? AND organizationId = ?")
    .bind(envelope.userId, envelope.orgId)
    .first<{ id: string }>();
  const reason =
    !job.role || member?.id !== sub.memberId
      ? "No longer a member of this company"
      : mayReceive(job.role, sub.name)
        ? null
        : "No longer a company admin";
  if (reason) {
    await state.unsubscribe(sub.id);
    // Tells the endpoint it is over. No company data, and no retry.
    const body = { type: "terminated", error: { code: -32024, message: "Forbidden", data: { reason } } };
    await post(sub.url, sub.secrets, `msg_terminated_${crypto.randomUUID()}`, sub.id, JSON.stringify(body));
    return `terminated: ${reason}`;
  }

  const event = await eventOf(job, eventId);
  if (!event || event.name !== sub.name) return "no such event";
  const claim = await state.claim(sub.id, eventId, thresholdOf(event));
  if (claim.done) return "duplicate ignored";

  const sent = await post(sub.url, sub.secrets, claim.webhookId, sub.id, JSON.stringify({ ...event, cursor: null }));
  if (sent.ok) {
    await state.delivered(sub.id, eventId, thresholdOf(event));
    return "delivered";
  }
  await state.failed(sub.id, sent.error);
  // The endpoint refused this one on purpose: trying again would change nothing.
  return sent.status === 410 || sent.status === 413 ? "refused by endpoint" : "retry";
}

export async function consumeEvents(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const parsed = EventMessage.safeParse(message.body);
    if (!parsed.success) {
      console.error("event message dropped: not the expected shape", message.id);
      message.ack();
      continue;
    }
    const { envelope, eventId, kind } = parsed.data;
    const where = JSON.stringify({
      org: tenantKey(envelope),
      requestId: envelope.requestId,
      eventId,
      kind,
      attempt: message.attempts,
    });
    try {
      const outcome = parsed.data.kind === "fanout" ? await fanOut(env, parsed.data) : await deliver(env, parsed.data);
      console.log("event message:", where, outcome);
      if (outcome === "retry") message.retry({ delaySeconds: retryDelay(message.attempts) });
      else message.ack();
    } catch (error) {
      console.error("event message will retry:", where, errorCode(error));
      message.retry({ delaySeconds: retryDelay(message.attempts) });
    }
  }
}
