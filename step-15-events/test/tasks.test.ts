// generate_sales_report as an MCP task, over the real local Workflows engine.
// The SDK client has no Tasks support, so these send the protocol's own messages.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CANCELLED_BY_USER, CONFIRM_KEY, TASKS_EXTENSION } from "../src/reports/tasks";
import { CONFIRM_EVENT } from "../src/reports/shapes";
import { APPROVER_DEMOTED, DECLINED, NOT_CONFIRMED, STARTER_LEFT } from "../src/reports/workflow";
import { seed, sql } from "./database";
import { Browser, callTool, mcpRequest, mockClientMetadata, rpc, type Tokens } from "./helpers";

const TASKS = { extensions: { [TASKS_EXTENSION]: {} }, elicitation: { form: {} } };
const LARGE = { from: "2025-07", to: "2026-12" };
const YEAR = { from: "2026-01", to: "2026-12" };

let admin: Browser, other: Browser;
let acme: string, beta: string;
let a: Tokens, b: Tokens;

beforeAll(async () => {
  mockClientMetadata();
  admin = await new Browser("task-admin").signUp();
  other = await new Browser("task-other").signUp();
  acme = await admin.createCompany("Acme");
  beta = await other.createCompany("Beta");
  await seed("demo-karachi", acme);
  await seed("demo-lahore", beta);
  a = await admin.connect(acme);
  b = await other.connect(beta);
});

let spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

const task = (who: Tokens, method: "get" | "update" | "cancel", taskId: string, more: object = {}, capabilities = TASKS) =>
  rpc(who, `tasks/${method}`, { taskId, ...more }, taskId, capabilities);
const get = async (who: Tokens, id: string) => (await task(who, "get", id)).result;
const answer = (who: Tokens, id: string, confirm = true) =>
  task(who, "update", id, { inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm } } } });
const generate = async (who: Tokens, args: object, capabilities: object = TASKS) => {
  const name = "generate_sales_report";
  const reply = await rpc(who, "tools/call", { name, arguments: args }, name, capabilities as Record<string, unknown>);
  expect(reply.error).toBeUndefined();
  return reply.result;
};
const record = async (id: string) =>
  (await sql("SELECT status, reason, current_step, built_at, published_at FROM reports WHERE report_id = $1", [id]))[0];
const reaches = (id: string, status: string) =>
  vi.waitFor(async () => expect((await record(id)).status).toBe(status), { timeout: 30_000, interval: 250 });
const engine = async (id: string) => (await (await env.SALES_REPORT.get(id)).status()).status;

async function join(name: string, role: "member" | "admin" = "member") {
  const who = await new Browser(name).signUp();
  await who.addTo(admin, acme, role);
  return { who, tokens: await who.connect(acme) };
}
const remove = async (who: Browser) =>
  expect(
    (await admin.post("/api/auth/organization/remove-member", { organizationId: acme, memberIdOrEmail: who.email })).status,
  ).toBe(200);
const demote = (who: Browser) =>
  env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(who.userId, acme).run();

/** Catches events instead of sending them, so the company can change in between. */
function holdEvents() {
  const real = env.SALES_REPORT.get.bind(env.SALES_REPORT);
  const held: { id: string; event: { type: string; payload: unknown } }[] = [];
  const spy = vi.spyOn(env.SALES_REPORT, "get").mockImplementation(
    async (id) =>
      ({ sendEvent: async (event: { type: string; payload: unknown }) => void held.push({ id, event }) }) as unknown as WorkflowInstance,
  );
  spies.push(spy);
  return {
    held,
    async release() {
      spy.mockRestore();
      for (const { id, event } of held) await (await real(id)).sendEvent(event);
    },
  };
}

describe("a task", () => {
  it("is advertised, handed out at once, and completes with the saved report", async () => {
    const discovered = await rpc(a, "server/discover");
    expect(discovered.result.capabilities.extensions).toHaveProperty([TASKS_EXTENSION]);

    const handle = await generate(a, YEAR);
    expect(handle).toMatchObject({ resultType: "task", status: "working", ttlMs: null, pollIntervalMs: 3000 });
    await reaches(handle.taskId, "awaiting_approval");
    const done = await get(a, handle.taskId);
    expect(done).toMatchObject({ resultType: "complete", status: "completed" });
    expect(done.result.isError).toBe(false);
    expect(done.result.structuredContent).toMatchObject({ state: "awaiting_approval", from: "2026-01", to: "2026-12" });
    expect(done.result.structuredContent.report.months).toHaveLength(12);

    // A completed task stays completed: cancel changes nothing, and publishing still works.
    expect((await task(a, "cancel", handle.taskId)).result).toMatchObject({ resultType: "complete" });
    expect((await record(handle.taskId)).status).toBe("awaiting_approval");
    await callTool(a, "approve_report", { run_id: handle.taskId });
    await reaches(handle.taskId, "published");
    expect((await get(a, handle.taskId)).status).toBe("completed");
  });

  it("asks before a report over a year, and runs it when the owner confirms", async () => {
    const { taskId } = await generate(a, LARGE);
    await reaches(taskId, "input_required");
    const asking = await get(a, taskId);
    expect(asking.status).toBe("input_required");
    expect(asking.inputRequests[CONFIRM_KEY]).toMatchObject({ method: "elicitation/create", params: { mode: "form" } });
    const [{ orders }] = await sql(
      "SELECT count(*)::int AS orders FROM orders WHERE org_id = $1 AND order_date >= '2025-07-01' AND order_date < '2027-01-01'",
      [acme],
    );
    expect(asking.inputRequests[CONFIRM_KEY].params.message).toContain(`18 months (2025-07 to 2026-12) and ${orders} orders`);

    // An unknown key is acknowledged and ignored.
    expect((await task(a, "update", taskId, { inputResponses: { nope: { action: "accept" } } })).error).toBeUndefined();
    expect((await record(taskId)).status).toBe("input_required");

    expect((await answer(a, taskId)).result).toMatchObject({ resultType: "complete" });
    await reaches(taskId, "awaiting_approval");
    const months = (await get(a, taskId)).result.structuredContent.report.months;
    expect(months).toHaveLength(18);
    expect([months[0].month, months[17].month]).toEqual(["2025-07", "2026-12"]);
  });

  it("is cancelled when the owner says no, or says nothing", async () => {
    const no = await generate(a, LARGE);
    await reaches(no.taskId, "input_required");
    await answer(a, no.taskId, false);
    await reaches(no.taskId, "cancelled");
    expect(await get(a, no.taskId)).toMatchObject({ status: "cancelled", statusMessage: DECLINED });

    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => void (await m.forceEventTimeout({ name: "confirmation" })));
    const silent = await generate(a, LARGE);
    await reaches(silent.taskId, "cancelled");
    expect((await record(silent.taskId)).reason).toBe(NOT_CONFIRMED);
  });

  it.each([
    ["while it waits for confirmation", LARGE, "input_required"],
    ["while it is working", YEAR, "running"],
  ])("terminates its Workflow run when cancelled %s", async (label, range, state) => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    // Keeps the working case from finishing before the cancel arrives.
    if (state === "running") {
      await runs.modifyAll(async (m) => void (await m.mockStepError({ name: "read-month-02" }, new Error("slow"), 3)));
    }
    const { taskId } = await generate(a, range);
    await reaches(taskId, state);
    expect((await task(a, "cancel", taskId)).error, label).toBeUndefined();
    expect(await get(a, taskId)).toMatchObject({ status: "cancelled", statusMessage: CANCELLED_BY_USER });
    await vi.waitFor(async () => expect(await engine(taskId)).toBe("terminated"), { timeout: 15_000 });
    expect(await record(taskId)).toMatchObject({ status: "cancelled", built_at: null });
  });

  it("is failed, with a JSON-RPC error and no database detail, when a step keeps failing", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read-month-03" }, new Error("Neon timeout"), 4);
    });
    const { taskId } = await generate(a, YEAR);
    await reaches(taskId, "failed");
    const after = await get(a, taskId);
    expect(after).toMatchObject({ status: "failed", error: { code: -32603 } });
    expect(JSON.stringify(after)).not.toContain("Neon timeout");
  });
});

describe("whose task it is", () => {
  it("refuses another company and a colleague on get, update and cancel, like a missing task", async () => {
    const owner = await join("task-owner");
    const colleague = await join("task-colleague", "admin");
    const { taskId } = await generate(owner.tokens, LARGE);
    await reaches(taskId, "input_required");
    const missing = (await task(b, "get", crypto.randomUUID())).error;
    expect(missing).toMatchObject({ code: -32602, message: "Task not found" });
    for (const who of [b, colleague.tokens]) {
      for (const method of ["get", "update", "cancel"] as const) {
        const more = method === "update" ? { inputResponses: { [CONFIRM_KEY]: { action: "accept", content: { confirm: true } } } } : {};
        expect((await task(who, method, taskId, more)).error).toEqual(missing);
      }
    }
    expect((await record(taskId)).status).toBe("input_required");
    expect(await engine(taskId)).not.toBe("terminated");
    expect((await task(a, "get", "not-an-id")).error).toEqual(missing);
  });

  it("needs the client to declare the extension", async () => {
    const { taskId } = await generate(a, YEAR);
    expect((await task(a, "get", taskId, {}, {} as typeof TASKS)).error.code).toBe(-32021);
  });

  it("does not take an answer event that names somebody else", async () => {
    const { taskId } = await generate(a, LARGE);
    await reaches(taskId, "input_required");
    await (await env.SALES_REPORT.get(taskId)).sendEvent({ type: CONFIRM_EVENT, payload: { userId: other.userId, confirmed: true } });
    await reaches(taskId, "cancelled");
  });
});

describe("authority at run time", () => {
  it("cancels the task when its owner is removed after answering", async () => {
    const owner = await join("task-leaver");
    const { taskId } = await generate(owner.tokens, LARGE);
    await reaches(taskId, "input_required");
    const events = holdEvents();
    await answer(owner.tokens, taskId);
    expect(events.held).toHaveLength(1);
    await remove(owner.who);
    await events.release();
    await reaches(taskId, "cancelled");
    expect(await record(taskId)).toMatchObject({ reason: STARTER_LEFT, built_at: null, current_step: "confirm" });
  });

  it("refuses a removed owner's answer, and cancels with that reason when the wait ends", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => void (await m.forceEventTimeout({ name: "confirmation" })));
    const owner = await join("task-gone");
    // Hold the start, so the removal happens before the wait can end.
    const create = env.SALES_REPORT.create.bind(env.SALES_REPORT);
    let held: Parameters<typeof create>[0];
    const spy = vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (options) => {
      held = options;
      return undefined as unknown as WorkflowInstance;
    });
    spies.push(spy);
    const { taskId } = await generate(owner.tokens, LARGE);
    await remove(owner.who);
    const refused = await mcpRequest(owner.tokens.access_token, "tasks/update", { taskId, inputResponses: {} }, taskId, TASKS);
    expect(refused.status).toBe(401);
    spy.mockRestore();
    await create(held!);
    await vi.waitFor(async () => expect((await record(taskId)).reason).toBe(STARTER_LEFT), { timeout: 30_000 });
    expect((await record(taskId)).built_at).toBeNull();
  });

  it("goes on when the owner is only demoted, but publishes nothing for a demoted approver", async () => {
    const owner = await join("task-demoted", "admin");
    const { taskId } = await generate(owner.tokens, LARGE);
    await reaches(taskId, "input_required");
    await demote(owner.who);
    // Any member may run a report, so the right to confirm it is still there.
    await answer(owner.tokens, taskId);
    await reaches(taskId, "awaiting_approval");

    const approver = await join("task-approver", "admin");
    const events = holdEvents();
    await callTool(approver.tokens, "approve_report", { run_id: taskId });
    await demote(approver.who);
    await events.release();
    await reaches(taskId, "refused");
    expect(await record(taskId)).toMatchObject({ reason: APPROVER_DEMOTED, published_at: null });
    const after = await get(owner.tokens, taskId);
    expect(after.status).toBe("completed");
    expect(after.result.structuredContent).toMatchObject({ state: "refused", report: null });
  });
});

describe("without Tasks", () => {
  it("gives a run ID, which get_report_status follows", async () => {
    const reply = await generate(a, YEAR, {});
    expect(reply.resultType).toBe("complete");
    await reaches(reply.structuredContent.runId, "awaiting_approval");
  });

  it("asks in the chat before a large report, and runs it on the second call", async () => {
    // A client with Tasks but no forms is treated the same way.
    for (const capabilities of [{}, { extensions: TASKS.extensions }]) {
      const first = await generate(a, LARGE, capabilities);
      expect(first.isError).toBe(true);
      expect(first.content[0].text).toContain("18 months");
    }
    const second = await generate(a, { ...LARGE, confirm_large: true }, {});
    await reaches(second.structuredContent.runId, "awaiting_approval");
  });

  it("never lets the model confirm for a client that can ask the user", async () => {
    const { taskId } = await generate(a, { ...LARGE, confirm_large: true });
    await reaches(taskId, "input_required");
  });

  it("refuses a bad range", async () => {
    for (const range of [{ from: "2026-05", to: "2026-01" }, { from: "2020-01", to: "2026-01" }, { from: "2027-01", to: "2027-02" }]) {
      expect((await generate(a, range)).isError, range.from).toBe(true);
    }
  });
});
