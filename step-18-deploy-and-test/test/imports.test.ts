// Bulk imports. Messages are normally caught on their way to the queue and handed
// to the consumer by the test, so it decides when each is delivered and what
// happens in between. The last test lets the real local queue deliver them.
import { createExecutionContext, createMessageBatch, getQueueResult, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import { GAVE_UP } from "../src/imports/consumer";
import { parseCsv } from "../src/imports/csv";
import type { ImportMessage } from "../src/imports/message";
import { userStateOf } from "../src/tenant/user-state";
import { seed, sql, urls } from "./database";
import { Browser, callTool, mockClientMetadata, type Tokens } from "./helpers";

const QUEUE = "learn-mcp-step-18-order-imports";
const DLQ = `${QUEUE}-dlq`;

let admin: Browser, other: Browser;
let acme: string, beta: string;
let a: Tokens, b: Tokens;

beforeAll(async () => {
  mockClientMetadata();
  admin = await new Browser("imp-admin").signUp();
  other = await new Browser("imp-other").signUp();
  acme = await admin.createCompany("Acme");
  beta = await other.createCompany("Beta");
  await seed("demo-karachi", acme);
  await seed("demo-karachi", beta);
  a = await admin.connect(acme);
  b = await other.connect(beta);
});

// One admin runs every import here, and a confirmed one counts as two writes,
// so the write limit (tested in drafts.test.ts) is reset before each test.
beforeEach(async () => {
  for (const [orgId, userId] of [[acme, admin.userId], [beta, other.userId]] as const) {
    await runInDurableObject(userStateOf({ orgId, userId }), (_, state) => void state.storage.sql.exec("DELETE FROM hits"));
  }
});

let held: ImportMessage[] = [];
let holding: { mockRestore(): void } | undefined;
const hold = () => {
  const spy = vi.spyOn(env.IMPORTS, "sendBatch").mockImplementation(async (messages) => {
    held.push(...[...messages].map((m) => structuredClone(m.body as ImportMessage)));
    return undefined as never;
  });
  holding = spy;
  return spy;
};
afterEach(() => holding?.mockRestore());

const GOOD = "Al-Noor Traders,2026-01-05,White Sugar 50 kg,1";
const csv = (...rows: string[]) => ["customer,order_date,product,quantity", ...rows].join("\n");
const many = (n: number) => csv(...Array<string>(n).fill(GOOD));

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;
const status = async (who: Tokens, id?: string) =>
  (await call(who, "get_import_status", id ? { import_id: id } : {})).structuredContent;

/** Starts an import and returns its messages without delivering them. */
async function start(who: Tokens, text: string) {
  hold();
  held = [];
  const reply = await call(who, "bulk_import_orders", { csv: text });
  expect(reply.isError, reply.content[0].text).toBeFalsy();
  return { id: reply.structuredContent.importId as string, messages: held };
}

async function deliver(queue: string, ...bodies: unknown[]) {
  const batch = createMessageBatch(
    queue,
    bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })),
  );
  const ctx = createExecutionContext();
  await worker.queue(batch, env);
  return getQueueResult(batch, ctx);
}

const orders = (importId: string) =>
  sql("SELECT org_id, order_no, created_by FROM orders WHERE source_key LIKE $1 ORDER BY order_id", [
    `import:${importId}:%`,
  ]);

/** An admin of Acme besides the founder, so they can be demoted or removed. */
async function secondAdmin(name: string) {
  const who = await new Browser(name).signUp();
  await who.addTo(admin, acme, "admin");
  return { who, tokens: await who.connect(acme) };
}

async function removeFromAcme(who: Browser) {
  const removed = await admin.post("/api/auth/organization/remove-member", {
    organizationId: acme,
    memberIdOrEmail: who.email,
  });
  expect(removed.status).toBe(200);
}

async function demote(who: Browser) {
  const member = await env.DB.prepare("SELECT id FROM member WHERE organizationId = ? AND userId = ?")
    .bind(acme, who.userId)
    .first<{ id: string }>();
  const changed = await admin.post("/api/auth/organization/update-member-role", {
    organizationId: acme,
    memberId: member!.id,
    role: "member",
  });
  expect(changed.status).toBe(200);
}

describe("starting an import", () => {
  it("answers at once with batches of 50, each carrying the caller's envelope", async () => {
    const { id, messages } = await start(a, many(120));
    expect(messages.map((m) => m.rows.length)).toEqual([50, 50, 20]);
    for (const m of messages) {
      expect(m.envelope).toEqual({ orgId: acme, userId: admin.userId, requestId: expect.any(String) });
      expect(m.importId).toBe(id);
    }
    expect(await orders(id)).toEqual([]);
    expect(await status(a, id)).toMatchObject({ state: "running", finished: false, totalRows: 120, rowsNotProcessed: 120 });
  });

  it("is for admins only", async () => {
    const rep = await new Browser("imp-rep").signUp();
    await rep.addTo(admin, acme);
    const tokens = await rep.connect(acme);
    const send = hold();
    const reply = await call(tokens, "bulk_import_orders", { csv: many(1) });
    expect(reply.content[0].text).toContain("403 Forbidden");
    expect(send).not.toHaveBeenCalled();
    expect(await sql("SELECT 1 FROM imports WHERE user_id = $1", [rep.userId])).toEqual([]);
  });

  it("refuses a bad file as a whole, and queues nothing", async () => {
    const send = hold();
    for (const text of ["customer,date\nx,y", csv(), many(501), csv("a,b,c"), csv('"open,2026-01-01,x,1')]) {
      const reply = await call(a, "bulk_import_orders", { csv: text });
      expect(reply.content[0].text, text.slice(0, 60)).toContain("Nothing was imported");
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("reads quoted fields, either line ending and blank lines", () => {
    const text = '﻿customer,order_date,product,quantity\r\n"Ali, ""A"" & Co",2026-01-01,Tea,2\r\n\r\nB,2026-01-02,Tea,\r\n';
    expect(parseCsv(text)).toEqual({
      rows: [
        { n: 1, customer: 'Ali, "A" & Co', order_date: "2026-01-01", product: "Tea", quantity: "2" },
        { n: 2, customer: "B", order_date: "2026-01-02", product: "Tea", quantity: "" },
      ],
    });
  });

  it("marks the import when the queue will not take it", async () => {
    holding = vi.spyOn(env.IMPORTS, "sendBatch").mockRejectedValue(new Error("queue down"));
    const reply = await call(a, "bulk_import_orders", { csv: many(1) });
    expect(reply.isError).toBe(true);
    expect(await status(a)).toMatchObject({ state: "send_failed", finished: true, rowsDone: 0 });
  });
});

describe("the consumer", () => {
  it("records good rows, reports bad ones, and changes nothing when delivered again", async () => {
    const { id, messages } = await start(
      a,
      csv(
        GOOD,
        "orders@alnoor.example,2026-01-06,basmati rice 25 kg,3",
        "Nobody At All,2026-01-05,White Sugar 50 kg,1",
        "Al-Noor Traders,2026-02-30,White Sugar 50 kg,1",
        "Al-Noor Traders,2026-01-05,No Such Thing,1",
        "Al-Noor Traders,2026-01-05,White Sugar 50 kg,0",
        "Al-Noor Traders,0000-01-01,White Sugar 50 kg,1",
      ),
    );
    expect((await deliver(QUEUE, ...messages)).explicitAcks).toEqual(["m0"]);
    const made = await orders(id);
    expect(made).toHaveLength(2);
    expect(made.every((o) => o.org_id === acme && o.created_by === admin.userId)).toBe(true);
    const after = await status(a, id);
    expect(after).toMatchObject({ state: "finished", finished: true, rowsDone: 2, rowsFailed: 5, rowsNotProcessed: 0 });
    expect(after.firstFailures.map((f: { row: number }) => f.row)).toEqual([3, 4, 5, 6, 7]);
    expect(after.firstFailures[0].reason).toBe("Customer not found");

    // The same batch again, and two copies in one batch.
    await deliver(QUEUE, ...messages);
    await deliver(QUEUE, ...messages, ...messages);
    expect(await orders(id)).toEqual(made);
    expect(await status(a, id)).toEqual(after);
    // Prices come from the product list.
    const [price] = await sql(
      `SELECT count(*)::int AS n FROM order_items i
       JOIN orders o ON o.org_id = i.org_id AND o.order_id = i.order_id
       JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE o.source_key LIKE $1 AND i.unit_price = p.list_price`,
      [`import:${id}:%`],
    );
    expect(price!.n).toBe(2);
  });

  it("gives every order its own number, also beside create_order", async () => {
    const { id, messages } = await start(a, many(60));
    await Promise.all([
      deliver(QUEUE, messages[0]),
      deliver(QUEUE, messages[1]),
      deliver(QUEUE, messages[0]),
      call(a, "create_order", { customer: "Al-Noor Traders", items: [{ product: "White Sugar 50 kg", quantity: 1 }] }),
    ]);
    const made = await orders(id);
    expect(made).toHaveLength(60);
    expect(new Set(made.map((o) => o.order_no)).size).toBe(60);
  });

  // In the bypass run the Worker is a superuser, which no REVOKE stops.
  it.skipIf(urls.TEST_BYPASS)("retries when the database cannot take the write, and records nothing", async () => {
    const { id, messages } = await start(a, many(1));
    await sql("REVOKE INSERT ON import_rows FROM stockroom_app");
    try {
      const result = await deliver(QUEUE, messages[0]);
      expect(result.retryMessages.map((m) => m.msgId)).toEqual(["m0"]);
      expect(await orders(id)).toEqual([]);
    } finally {
      await sql("GRANT INSERT ON import_rows TO stockroom_app");
    }
  });

  it("drops what is not an import message", async () => {
    const { messages } = await start(a, many(1));
    const bad = [
      "hello",
      { ...messages[0], extra: 1 },
      { ...messages[0], envelope: { ...messages[0]!.envelope, orgId: "a:b" } },
    ];
    expect((await deliver(QUEUE, ...bad)).explicitAcks).toEqual(["m0", "m1", "m2"]);
  });
});

describe("authority when the message runs, not when it was sent", () => {
  it.each([
    ["removed", removeFromAcme, "no longer a member"],
    ["demoted", demote, "no longer a company admin"],
  ])("refuses the remaining batches when the user is %s mid-import", async (label, change, reason) => {
    const { who, tokens } = await secondAdmin(`imp-${label}`);
    const { id, messages } = await start(tokens, many(120));
    await deliver(QUEUE, messages[0]);
    expect(await orders(id)).toHaveLength(50);

    await change(who);
    const result = await deliver(QUEUE, messages[1], messages[2]);
    expect(result.explicitAcks).toEqual(["m0", "m1"]);
    expect(await orders(id)).toHaveLength(50);
    const [record] = await sql("SELECT status, reason FROM imports WHERE import_id = $1", [id]);
    expect(record).toMatchObject({ status: "refused", reason: expect.stringContaining(reason) });
    const [rows] = await sql("SELECT count(*)::int AS n FROM import_rows WHERE import_id = $1", [id]);
    expect(rows!.n).toBe(50);

    // Getting the role back does not restart it.
    if (label === "demoted") {
      await env.DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ?").bind(who.userId).run();
      await deliver(QUEUE, messages[1]);
      expect(await orders(id)).toHaveLength(50);
      expect(await status(tokens, id)).toMatchObject({ state: "refused", finished: true, rowsDone: 50, rowsNotProcessed: 70 });
    }
  });

  it("leaves a finished import finished when a late copy arrives after a demotion", async () => {
    const { who, tokens } = await secondAdmin("imp-late");
    const { id, messages } = await start(tokens, many(1));
    await deliver(QUEUE, messages[0]);
    await demote(who);
    await deliver(QUEUE, messages[0]);
    expect(await status(tokens, id)).toMatchObject({ state: "finished", rowsDone: 1 });
  });
});

describe("the dead-letter queue", () => {
  it("fails the rows that never got through, keeps the done ones, and ends the import", async () => {
    const { id, messages } = await start(a, many(60));
    await deliver(QUEUE, messages[0]);
    await deliver(DLQ, messages[0], messages[1]);
    const after = await status(a, id);
    expect(after).toMatchObject({ state: "finished", rowsDone: 50, rowsFailed: 10 });
    expect(after.failureReasons).toEqual([{ reason: GAVE_UP, rows: 10 }]);
    expect(await orders(id)).toHaveLength(50);
  });

  it("reports an import still unfinished after a day as stalled", async () => {
    const { id } = await start(a, many(1));
    await sql("UPDATE imports SET created_at = now() - interval '25 hours' WHERE import_id = $1", [id]);
    expect(await status(a, id)).toMatchObject({ state: "stalled", finished: true, rowsNotProcessed: 1 });
  });
});

describe("no import reaches another company or person", () => {
  it("writes nothing when the envelope does not own the import", async () => {
    const mine = await start(a, many(2));
    const theirs = await start(b, many(2));
    const { envelope } = mine.messages[0]!;
    const forged = [
      // Acme's person naming Beta's import, or claiming Beta as their company.
      { ...mine.messages[0], importId: theirs.id },
      { ...mine.messages[0], envelope: { ...envelope, orgId: beta } },
      { ...theirs.messages[0], envelope: { ...theirs.messages[0]!.envelope, userId: admin.userId } },
    ];
    await deliver(QUEUE, ...forged);
    await deliver(DLQ, ...forged);
    for (const id of [mine.id, theirs.id]) {
      expect(await orders(id)).toEqual([]);
      expect(await sql("SELECT 1 FROM import_rows WHERE import_id = $1", [id])).toEqual([]);
      const [record] = await sql("SELECT status FROM imports WHERE import_id = $1", [id]);
      expect(record!.status).toBe("running");
    }
  });

  it("shows a status only to the person who started it", async () => {
    const { id } = await start(a, many(1));
    const colleague = await secondAdmin("imp-colleague");
    for (const who of [b, colleague.tokens]) {
      const reply = await call(who, "get_import_status", { import_id: id });
      expect(reply.content[0].text).toContain("No import of yours");
    }
    expect((await call(colleague.tokens, "get_import_status")).isError).toBe(true);
  });
});

describe("through the local queue", () => {
  it("finishes without anyone delivering by hand", async () => {
    const reply = await call(a, "bulk_import_orders", { csv: many(55) });
    const id = reply.structuredContent.importId;
    await vi.waitFor(async () => expect(await status(a, id)).toMatchObject({ state: "finished", rowsDone: 55 }), {
      timeout: 30_000,
      interval: 1000,
    });
  });
});
