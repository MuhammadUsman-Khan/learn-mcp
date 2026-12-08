// The MCP Events extension (io.modelcontextprotocol/events, Beta). SDK v2 does
// not implement it, so the methods are custom request handlers, as for Tasks.
// Offered: poll (no server state) and webhook. Push (events/stream) is not built.
//
// No method takes a company or a user: both come from the token, and a person's
// subscriptions live in their own Durable Object, so nobody can reach another's.
import { requireWriteScope } from "../scopes";
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { UNAVAILABLE, withDatabase } from "../reply";
import type { Tenant } from "../tenant/context";
import { userStateOf } from "../tenant/user-state";
import { eventsAfter, latestSeq } from "./outbox";
import { EVENT_TYPES, EventName, matches, mayReceive } from "./types";
import { isSecret, urlProblem, verifyEndpoint } from "./webhook";

export const NOT_FOUND = -32023;
export const FORBIDDEN = -32024;
export const EXHAUSTED = -32025;
export const UNSUPPORTED = -32026;
export const CALLBACK_FAILED = -32027;

export const MAX_SUBSCRIPTIONS = 10;
const TTL = { min: 5 * 60_000, default: 60 * 60_000, max: 24 * 60 * 60_000 };
const VERIFIED_MS = 60 * 60_000;
const POLL_MS = 30_000;

const invalid = (message: string) => new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** The event and its checked arguments, for a caller who may receive it right now. */
function allowed(tenant: Tenant, name: string, args: unknown) {
  const event = EventName.safeParse(name);
  if (!event.success) throw new ProtocolError(NOT_FOUND, "NotFound", { kind: "event" });
  if (!mayReceive(tenant.role, event.data)) {
    throw new ProtocolError(FORBIDDEN, "Forbidden", { reason: "Only a company admin can receive this event" });
  }
  const parsed = EVENT_TYPES[event.data].arguments.safeParse(args ?? {});
  if (!parsed.success) throw invalid("arguments do not match the event's inputSchema");
  return { name: event.data, args: parsed.data };
}

/** The same for the same person, URL, event and arguments. A routing handle, not a secret. */
async function subscriptionId(tenant: Tenant, url: string, name: string, args: Record<string, unknown>) {
  const canonical = JSON.stringify([tenant.orgId, tenant.userId, url, name, Object.entries(args).sort()]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return `sub_${[...new Uint8Array(hash).slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

// The cursor is a position in this company's outbox. It grants nothing: the
// company still comes from the token.
const encodeCursor = (seq: number) => btoa(`seq:${seq}`);
function decodeCursor(cursor: string): number {
  const found = /^seq:(\d{1,15})$/.exec(/^[A-Za-z0-9+/]+={0,2}$/.test(cursor) && cursor.length % 4 === 0 ? atob(cursor) : "");
  if (!found) throw invalid("That cursor is not valid. Poll again with cursor null.");
  return Number(found[1]);
}

const Name = z.string().max(100);
const Args = z.record(z.string(), z.unknown()).optional();
const Url = z.string().max(2048);

export function registerEventMethods(server: McpServer, tenant: Tenant): void {
  server.server.setRequestHandler("events/list", { params: z.looseObject({}) }, async () => ({
    events: EventName.options
      .filter((name) => mayReceive(tenant.role, name))
      .map((name) => {
        const { title, description, inputSchema, payloadSchema } = EVENT_TYPES[name];
        return { name, title, description, delivery: ["poll", "webhook"], inputSchema, payloadSchema };
      }),
  }));

  server.server.setRequestHandler(
    "events/poll",
    {
      params: z.looseObject({
        name: Name,
        arguments: Args,
        cursor: z.string().max(100).nullish(),
        maxAgeMs: z.number().int().min(0).max(31_536_000_000).optional(),
        maxEvents: z.number().int().min(1).optional(),
      }),
    },
    async (params) => {
      const { name, args } = allowed(tenant, params.name, params.arguments);
      const after = params.cursor ? decodeCursor(params.cursor) : null;
      const limit = Math.min(params.maxEvents ?? 25, 50);
      const since = params.maxAgeMs === undefined ? null : new Date(Date.now() - params.maxAgeMs).toISOString();
      const found = await withDatabase(tenant, async (query) => ({
        latest: await latestSeq(query, tenant.orgId),
        // No cursor means "start from now".
        rows: after === null ? [] : await eventsAfter(query, tenant.orgId, name, after, since, limit + 1),
      }));
      if (!found) throw new ProtocolError(ProtocolErrorCode.InternalError, UNAVAILABLE);
      const page = found.rows.slice(0, limit);
      const hasMore = found.rows.length > limit;
      return {
        events: page.map((r) => r.event).filter((e) => matches(args, e)),
        cursor: encodeCursor(hasMore ? page.at(-1)!.seq : Math.max(found.latest, after ?? 0)),
        // True when maxAgeMs may have skipped older events.
        truncated: since !== null && after !== null && after < found.latest && (page[0]?.seq ?? found.latest + 1) > after + 1,
        hasMore,
        nextPollMs: POLL_MS,
      };
    },
  );

  server.server.setRequestHandler(
    "events/subscribe",
    {
      params: z.looseObject({
        name: Name,
        arguments: Args,
        delivery: z.looseObject({ mode: z.string().max(20).optional(), url: Url, secret: z.string().max(200) }),
        ttlMs: z.number().int().min(0).nullish(),
      }),
    },
    async ({ name: wanted, arguments: given, delivery, ttlMs }, ctx) => {
      requireWriteScope(ctx);
      const { name, args } = allowed(tenant, wanted, given);
      if (delivery.mode && delivery.mode !== "webhook") {
        throw new ProtocolError(UNSUPPORTED, "Unsupported", { feature: "deliveryMode", value: delivery.mode });
      }
      const problem = urlProblem(delivery.url);
      if (problem) throw invalid(problem);
      if (!isSecret(delivery.secret)) throw invalid("delivery.secret must be whsec_ and base64 of 24 to 64 bytes");

      const state = userStateOf(tenant);
      // Subscribing can make the server POST somewhere, so it counts as a write.
      if (!(await state.take()).ok) throw new ProtocolError(EXHAUSTED, "ResourceExhausted", { limit: "writes_per_minute" });
      const id = await subscriptionId(tenant, delivery.url, name, args);
      if (!(await state.hasRoom(id, MAX_SUBSCRIPTIONS))) {
        throw new ProtocolError(EXHAUSTED, "ResourceExhausted", { limit: "subscriptions", max: MAX_SUBSCRIPTIONS });
      }
      if (!(await state.isVerified(delivery.url))) {
        const failure = await verifyEndpoint(delivery.url, delivery.secret, id);
        if (failure) throw new ProtocolError(CALLBACK_FAILED, "CallbackEndpointError", { reason: failure });
        await state.verified(delivery.url, Date.now() + VERIFIED_MS);
      }
      // Which membership this is: if they leave and are invited back, it differs.
      const member = await env.DB.prepare("SELECT id FROM member WHERE userId = ? AND organizationId = ?")
        .bind(tenant.userId, tenant.orgId)
        .first<{ id: string }>();
      if (!member) throw new ProtocolError(FORBIDDEN, "Forbidden", { reason: "Not a member" });

      // No expiry is never granted: an abandoned endpoint stops within a day.
      const ttl = ttlMs === null ? TTL.max : Math.min(TTL.max, Math.max(TTL.min, ttlMs ?? TTL.default));
      const expiresAt = Date.now() + ttl;
      const status = await state.subscribe({
        id,
        name,
        args: JSON.stringify(args),
        url: delivery.url,
        secret: delivery.secret,
        memberId: member.id,
        expiresAt,
      });
      return {
        id,
        refreshBefore: new Date(expiresAt).toISOString(),
        cursor: null, // webhook deliveries are not replayed: poll for that
        truncated: false,
        ...(status ? { deliveryStatus: status } : {}),
      };
    },
  );

  server.server.setRequestHandler(
    "events/unsubscribe",
    { params: z.looseObject({ name: Name, arguments: Args, delivery: z.looseObject({ url: Url }) }) },
    async ({ name, arguments: given, delivery }) => {
      // No role check: anyone may stop their own deliveries.
      const event = EventName.safeParse(name).data;
      const args = event && EVENT_TYPES[event].arguments.safeParse(given ?? {}).data;
      const removed =
        event && args && (await userStateOf(tenant).unsubscribe(await subscriptionId(tenant, delivery.url, event, args)));
      if (!removed) throw new ProtocolError(NOT_FOUND, "NotFound", { kind: "subscription" });
      return {};
    },
  );
}
