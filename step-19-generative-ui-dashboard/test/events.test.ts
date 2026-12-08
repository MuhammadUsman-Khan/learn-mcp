// Events: the outbox, the queue consumer, poll and webhook delivery, and the
// fallback tool. The queue's sends are held, so each test runs the consumer
// itself and can change the company in between. The webhook endpoint and DNS are
// faked; nothing leaves the machine.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { consumeEvents } from "../src/events/consumer";
import type { EventMessage } from "../src/events/message";
import { CALLBACK_FAILED, FORBIDDEN, NOT_FOUND } from "../src/events/methods";
import { sweepOutbox } from "../src/events/sweep";
import { EVENTS_EXTENSION } from "../src/events/types";
import { userStateOf } from "../src/tenant/user-state";
import { isPublicAddress, sign, urlProblem } from "../src/events/webhook";
import { seed, sql } from "./database";
import { Browser, CLIENT, REDIRECT, callTool, rpc, type Tokens } from "./helpers";

const SECRET = `whsec_${btoa("0123456789abcdef0123456789abcdef")}`;
const HOOK = "https://hooks.example.com/events";

type Received = { url: string; headers: Headers; body: any; raw: string; redirect: string };
let received: Received[] = [];
let ip = "93.184.216.34";
let answer: (body: any) => Response;
const echo = (body: any) => (body.type === "verification" ? Response.json({ challenge: body.challenge }) : new Response("ok"));

function fakeNetwork() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    if (request.url === CLIENT) {
      return Response.json({
        client_id: CLIENT,
        client_name: "Claude",
        redirect_uris: [REDIRECT],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      });
    }
    if (request.url.startsWith("https://cloudflare-dns.com/")) {
      const type = new URL(request.url).searchParams.get("type");
      return Response.json({ Answer: type === "A" ? [{ type: 1, data: ip }] : [] });
    }
    const raw = await request.text();
    const body = JSON.parse(raw);
    received.push({ url: request.url, headers: request.headers, body, raw, redirect: init?.redirect ?? "follow" });
    return answer(body);
  });
}

/** What was posted, leaving out the verification handshake. */
const posted = () => received.filter((r) => r.body.type !== "verification");

let queued: EventMessage[] = [];

/** Runs the consumer on one message and says what it did with it. */
async function consume(body: unknown, attempts = 1) {
  const done = { acked: false, delay: undefined as number | undefined };
  const message = {
    id: crypto.randomUUID(),
    body,
    attempts,
    timestamp: new Date(),
    ack: () => void (done.acked = true),
    retry: (o?: { delaySeconds?: number }) => void (done.delay = o?.delaySeconds ?? 0),
  };
  await consumeEvents({ queue: "learn-mcp-step-19-events", messages: [message] } as unknown as MessageBatch, env);
  return done;
}

/** Consumes everything queued, including what that queues. */
async function drain() {
  const seen: EventMessage[] = [];
  while (queued.length) {
    const next = queued.shift()!;
    seen.push(next);
    await consume(next);
  }
  return seen;
}

let admin: Browser, other: Browser;
let acme: string, beta: string;
let a: Tokens, b: Tokens;
let product: string, customer: { name: string; email: string };

async function join(name: string, role: "member" | "admin" = "member") {
  const who = await new Browser(name).signUp();
  await who.addTo(admin, acme, role);
  return { who, tokens: await who.connect(acme) };
}

beforeAll(async () => {
  fakeNetwork();
  admin = await new Browser("ev-admin").signUp();
  other = await new Browser("ev-other").signUp();
  acme = await admin.createCompany("Acme");
  beta = await other.createCompany("Beta");
  await seed("demo-karachi", acme);
  await seed("demo-lahore", beta);
  a = await admin.connect(acme);
  b = await other.connect(beta);
  product = (await sql("SELECT name FROM products WHERE org_id = $1 ORDER BY name LIMIT 1", [acme]))[0].name;
  customer = (await sql("SELECT name, email FROM customers WHERE org_id = $1 ORDER BY name LIMIT 1", [acme]))[0];
});

beforeEach(async () => {
  // Every test starts with a fresh write limit for the admin who does most of the writing.
  await runInDurableObject(userStateOf({ orgId: acme, userId: admin.userId }), (_, state) => {
    state.storage.sql.exec("DELETE FROM hits");
  });
  vi.restoreAllMocks();
  fakeNetwork();
  received = [];
  queued = [];
  ip = "93.184.216.34";
  answer = echo;
  vi.spyOn(env.EVENTS, "sendBatch").mockImplementation(async (messages) => {
    for (const m of messages) queued.push(m.body as EventMessage);
    return undefined as unknown as QueueSendBatchResponse;
  });
});

afterEach(async () => {
  // Each test starts with no subscriptions of the two admins.
  for (const tokens of [a, b]) {
    for (const name of ["order.created", "sales.threshold_reached"]) {
      await unsubscribe(tokens, name);
    }
  }
});

const subscribe = (who: Tokens, name = "order.created", url = HOOK, more: object = {}) =>
  rpc(who, "events/subscribe", { name, arguments: {}, delivery: { mode: "webhook", url, secret: SECRET }, ...more }, name);
const unsubscribe = (who: Tokens, name = "order.created", url = HOOK) =>
  rpc(who, "events/unsubscribe", { name, arguments: {}, delivery: { url } }, name);
const poll = async (who: Tokens, cursor: string | null, name = "order.created") =>
  rpc(who, "events/poll", { name, cursor }, name);
const order = async (who: Tokens = a, date?: string) => {
  const reply = await callTool(who, "create_order", {
    customer: customer.email,
    items: [{ product, quantity: 2 }],
    ...(date ? { order_date: date } : {}),
  });
  expect(reply.result.isError).toBeUndefined();
  return reply.result.structuredContent.order as { order_no: string; total: number };
};
const recent = async (who: Tokens, args: object = {}) => (await callTool(who, "list_recent_events", { ...args })).result;
const threshold = (value: number) => callTool(a, "update_company_settings", { sales_threshold: value });

describe("discovery", () => {
  it("declares the extension and lists the events a role may have", async () => {
    const found = (await rpc(a, "server/discover")).result.capabilities;
    expect(found.extensions[EVENTS_EXTENSION]).toEqual({});
    expect(found.events).toEqual({});
    const names = async (who: Tokens) => (await rpc(who, "events/list")).result.events.map((e: any) => e.name);
    expect(await names(a)).toEqual(["order.created", "sales.threshold_reached"]);
    const { tokens } = await join("ev-lister");
    expect(await names(tokens)).toEqual(["order.created"]);
    expect((await subscribe(tokens, "sales.threshold_reached")).error.code).toBe(FORBIDDEN);
    expect((await poll(tokens, null, "sales.threshold_reached")).error.code).toBe(FORBIDDEN);
    expect((await recent(tokens, { name: "sales.threshold_reached" })).isError).toBe(true);
  });
});

describe("delivery", () => {
  it("sends a signed, minimal event once, and ignores a duplicate", async () => {
    const subscribed = (await subscribe(a)).result;
    expect(subscribed.id).toMatch(/^sub_/);
    expect(subscribed.cursor).toBeNull();
    expect((await subscribe(a)).result.id).toBe(subscribed.id);
    // The handshake happens once per person and URL.
    expect(received).toHaveLength(1);

    const saved = await order();
    const [fanout] = queued;
    expect(Object.keys(fanout!)).toEqual(["kind", "envelope", "eventId"]);
    const messages = await drain();
    expect(posted()).toHaveLength(1);
    const [got] = posted();
    expect(got!.body.data).toEqual({ order_id: saved.order_no, customer: customer.name, total: saved.total, currency: "PKR" });
    expect(got!.raw).not.toContain(customer.email);
    expect(got!.redirect).toBe("manual");
    expect(got!.headers.get("x-mcp-subscription-id")).toBe(subscribed.id);
    const id = got!.headers.get("webhook-id")!;
    const at = Number(got!.headers.get("webhook-timestamp"));
    expect(got!.headers.get("webhook-signature")).toBe(await sign(SECRET, id, at, got!.raw));

    // The queue may hand over either message again.
    for (const message of messages) await consume(message);
    await drain();
    expect(posted()).toHaveLength(1);
  });

  it("retries a failure under the same webhook-id, but not a 410", async () => {
    await subscribe(a);
    await order();
    await consume(queued.shift());
    const deliver = queued.shift()!;
    answer = () => new Response("no", { status: 500 });
    expect(await consume(deliver)).toEqual({ acked: false, delay: 10 });
    expect((await subscribe(a)).result.deliveryStatus.lastError).toBe("http_5xx");
    answer = echo;
    expect((await consume(deliver, 2)).acked).toBe(true);
    expect(posted()).toHaveLength(2);
    expect(new Set(posted().map((p) => p.headers.get("webhook-id"))).size).toBe(1);

    await order();
    await consume(queued.shift());
    answer = () => new Response("gone", { status: 410 });
    expect(await consume(queued.shift())).toEqual({ acked: true, delay: undefined });
  });

  it("stops after unsubscribe", async () => {
    await subscribe(a);
    expect((await unsubscribe(a)).result).toBeDefined();
    expect((await unsubscribe(a)).error.code).toBe(NOT_FOUND);
    await order();
    await drain();
    expect(posted()).toEqual([]);
  });
});

describe("one company never receives another's events", () => {
  it("by webhook, poll, the fallback tool or a forged message", async () => {
    await subscribe(b, "order.created", "https://beta.example.com/hook");
    await subscribe(a);
    const start = (await poll(a, null)).result.cursor;
    const betaStart = (await poll(b, null)).result.cursor;
    const saved = await order();
    const messages = await drain();
    expect(posted().map((p) => p.url)).toEqual([HOOK]);

    expect((await poll(a, start)).result.events.map((e: any) => e.data.order_id)).toEqual([saved.order_no]);
    expect((await poll(b, betaStart)).result.events).toEqual([]);
    // Acme's cursor in Beta's hands is only a position in Beta's own list.
    expect((await poll(b, start)).result.events).toEqual([]);
    expect((await recent(b)).structuredContent.events).toEqual([]);

    // Messages that claim Beta for Acme's event, or Beta's person for Acme's subscription.
    const deliver = messages.find((m) => m.kind === "deliver")!;
    const eventId = deliver.eventId;
    const betaEnvelope = { orgId: beta, userId: other.userId, requestId: "forged" };
    await consume({ kind: "fanout", envelope: betaEnvelope, eventId });
    expect(queued).toEqual([]);
    await consume({ ...deliver, envelope: betaEnvelope });
    await consume({ ...deliver, envelope: { orgId: acme, userId: other.userId, requestId: "forged" } });
    expect(posted()).toHaveLength(1);

    // Beta cannot remove Acme's subscription by knowing its URL.
    expect((await unsubscribe(b)).error.code).toBe(NOT_FOUND);
  });
});

describe("authority at delivery time", () => {
  it("sends nothing to a person removed after the message was queued, even if invited back", async () => {
    const { who, tokens } = await join("ev-removed");
    await subscribe(tokens);
    await order();
    await consume(queued.shift());
    const deliver = queued.shift()!;
    const removed = await admin.post("/api/auth/organization/remove-member", {
      organizationId: acme,
      memberIdOrEmail: who.email,
    });
    expect(removed.status).toBe(200);
    await who.addTo(admin, acme);
    await consume(deliver);
    expect(posted().map((p) => p.body.type)).toEqual(["terminated"]);
    expect(posted()[0]!.raw).not.toContain(customer.name);
    await order();
    await drain();
    expect(posted()).toHaveLength(1);
  });

  it("does not even look for a removed person's subscriptions", async () => {
    const { who, tokens } = await join("ev-gone");
    await subscribe(tokens);
    await admin.post("/api/auth/organization/remove-member", { organizationId: acme, memberIdOrEmail: who.email });
    await order();
    await drain();
    expect(posted()).toEqual([]);
  });

  it("stops the threshold event for an admin demoted after it was queued", async () => {
    const { who, tokens } = await join("ev-demoted", "admin");
    await subscribe(tokens, "sales.threshold_reached");
    await threshold(1);
    await order(a, "2025-01-10");
    const crossing = queued.filter((m) => m.kind === "fanout");
    for (const message of crossing) await consume(message);
    queued = queued.filter((m) => m.kind === "deliver");
    await env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?")
      .bind(who.userId, acme)
      .run();
    await drain();
    expect(posted().map((p) => p.body.type)).toEqual(["terminated"]);
    await threshold(0);
  });
});

describe("the threshold", () => {
  it("fires once for a month and threshold, with the month's total", async () => {
    await subscribe(a, "sales.threshold_reached");
    await threshold(1);
    await order(a, "2025-02-10");
    await order(a, "2025-02-11");
    await drain();
    expect(posted()).toHaveLength(1);
    expect(posted()[0]!.body.data).toMatchObject({ month: "2025-02", threshold: 1, currency: "PKR" });
    const events = (await recent(a, { name: "sales.threshold_reached" })).structuredContent.events;
    expect(events.filter((e: any) => e.data.month === "2025-02")).toHaveLength(1);
    await threshold(0);
  });
});

describe("the outbox", () => {
  const count = async () => (await sql("SELECT count(*)::int AS n FROM event_outbox WHERE org_id = $1", [acme]))[0].n;

  it("keeps no event for a rolled-back order", async () => {
    const before = await count();
    const reply = await callTool(a, "create_order", {
      customer: customer.email,
      items: [{ product, quantity: 1 }, { product: "No such thing", quantity: 1 }],
    });
    expect(reply.result.isError).toBe(true);
    expect(await count()).toBe(before);
    expect(queued).toEqual([]);
  });

  it("keeps an event whose send failed, and the sweep sends it later", async () => {
    vi.mocked(env.EVENTS.sendBatch).mockRejectedValueOnce(new Error("queue down"));
    const saved = await order();
    expect(queued).toEqual([]);
    const unsent = () =>
      sql("SELECT data->>'order_id' AS order_id FROM event_outbox WHERE org_id = $1 AND published_at IS NULL", [acme]);
    expect(await unsent()).toEqual([{ order_id: saved.order_no }]);
    await sweepOutbox(env, 0);
    expect(queued).toHaveLength(1);
    expect(await unsent()).toEqual([]);
  });
});

describe("outbound requests are guarded", () => {
  it("rejects addresses that are not public", () => {
    for (const url of [
      "http://hooks.example.com/",
      "https://127.0.0.1/",
      "https://2130706433/",
      "https://[::1]/",
      "https://localhost/",
      "https://db.internal/",
      "https://intranet/",
      "https://user:pw@hooks.example.com/",
      "https://hooks.example.com:8443/",
    ]) {
      expect(urlProblem(url), url).not.toBeNull();
    }
    expect(urlProblem(HOOK)).toBeNull();
    for (const address of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.31.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "::ffff:10.0.0.1", "fd00::1", "fe80::1", "64:ff9b::a00:1", "2002:a00:1::"]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ["93.184.216.34", "172.32.0.1", "2606:4700::1111"]) expect(isPublicAddress(address)).toBe(true);
  });

  it("refuses a bad URL, a private DNS answer, a redirect and a wrong echo", async () => {
    expect((await subscribe(a, "order.created", "http://hooks.example.com/")).error.code).toBe(-32602);
    ip = "10.0.0.5";
    expect((await subscribe(a, "order.created", "https://private.example.com/")).error.code).toBe(CALLBACK_FAILED);
    expect(received).toEqual([]);
    ip = "93.184.216.34";
    answer = () => new Response(null, { status: 302, headers: { location: "http://10.0.0.5/" } });
    expect((await subscribe(a, "order.created", "https://redirect.example.com/")).error.code).toBe(CALLBACK_FAILED);
    expect(received).toHaveLength(1);
    answer = () => Response.json({ challenge: "wrong" });
    const refused = (await subscribe(a, "order.created", "https://wrong.example.com/")).error;
    expect(refused.data).toEqual({ reason: "challenge_failed" });
  });

  it("checks the address again at delivery", async () => {
    await subscribe(a);
    await order();
    await consume(queued.shift());
    ip = "169.254.169.254";
    expect((await consume(queued.shift())).delay).toBe(10);
    expect(posted()).toEqual([]);
  });
});

describe("bulk imports", () => {
  it("record one event per order", async () => {
    const start = (await poll(a, null)).result.cursor;
    const csv = `customer,order_date,product,quantity\n${customer.email},2025-03-01,${product},1\n${customer.email},2025-03-02,${product},1`;
    const reply = await callTool(a, "bulk_import_orders", { csv });
    expect(reply.result.isError).toBeUndefined();
    await vi.waitFor(async () => expect((await poll(a, start)).result.events).toHaveLength(2), { timeout: 30_000, interval: 500 });
  });
});
