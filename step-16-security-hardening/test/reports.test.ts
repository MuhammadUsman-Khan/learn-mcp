// The sales report Workflow, run for real by the local Workflows engine. Where a
// test needs something to happen mid-run, it holds the start or the approval on
// its way to the Workflow, changes the company, and then lets it through.
import { introspectWorkflow } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { compute, type Month } from "../src/reports/compute";
import { APPROVAL_EVENT } from "../src/reports/shapes";
import { APPROVER_DEMOTED, APPROVER_LEFT, EXPIRED, STARTER_LEFT } from "../src/reports/workflow";
import { seed, sql } from "./database";
import { Browser, callTool, mockClientMetadata, type Tokens } from "./helpers";

let admin: Browser, other: Browser;
let acme: string, beta: string;
let a: Tokens, b: Tokens;

beforeAll(async () => {
  mockClientMetadata();
  admin = await new Browser("rep-admin").signUp();
  other = await new Browser("rep-other").signUp();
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

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;
const status = async (who: Tokens, id: string) =>
  (await call(who, "get_report_status", { run_id: id })).structuredContent;
const record = async (id: string) =>
  (await sql("SELECT status, reason, current_step, approver_id, published_at FROM reports WHERE report_id = $1", [id]))[0];

const reaches = (id: string, state: string) =>
  vi.waitFor(async () => expect((await record(id)).status).toBe(state), { timeout: 30_000, interval: 250 });

async function start(who: Tokens, year = 2026): Promise<string> {
  const reply = await call(who, "start_sales_report", { year });
  expect(reply.isError, reply.content[0].text).toBeFalsy();
  return reply.structuredContent.runId;
}

/** Catches the approval event instead of sending it. `release` sends what was caught. */
function holdApprovals() {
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

/** A member of Acme besides the founder, so they can be demoted or removed. */
async function join(name: string, role: "member" | "admin") {
  const who = await new Browser(name).signUp();
  await who.addTo(admin, acme, role);
  return { who, tokens: await who.connect(acme) };
}

async function remove(who: Browser) {
  const removed = await admin.post("/api/auth/organization/remove-member", {
    organizationId: acme,
    memberIdOrEmail: who.email,
  });
  expect(removed.status).toBe(200);
}

const demote = (who: Browser) =>
  env.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ? AND organizationId = ?").bind(who.userId, acme).run();

describe("a whole run", () => {
  it("builds the year's figures, waits, and publishes when an admin approves", async () => {
    const rep = await join("rep-member", "member");
    const id = await start(rep.tokens);
    await reaches(id, "awaiting_approval");

    const [expected] = await sql(
      `SELECT count(DISTINCT o.order_id)::int AS orders, sum(i.quantity)::int AS units,
         sum(i.quantity * i.unit_price)::float8 AS revenue
       FROM orders o JOIN order_items i USING (org_id, order_id)
       WHERE o.org_id = $1 AND o.order_date >= '2026-01-01' AND o.order_date < '2027-01-01'`,
      [acme],
    );
    expect(expected.orders).toBeGreaterThan(0);
    const waiting = await status(rep.tokens, id);
    expect(waiting).toMatchObject({ state: "awaiting_approval", finished: false, publishedAt: null });
    expect(waiting.report.totals).toEqual(expected);
    expect(waiting.report.months).toHaveLength(12);
    expect(waiting.report.products.length).toBeLessThanOrEqual(5);
    for (const key of ["months", "products", "customers"]) {
      const [full] = await sql(
        `SELECT sum((g->>'revenue')::numeric)::float8 AS revenue FROM reports, jsonb_array_elements(summary->$2) g
         WHERE report_id = $1`,
        [id, key],
      );
      expect(full.revenue, key).toBe(expected.revenue);
    }

    // The member who started it may not approve it.
    expect((await call(rep.tokens, "approve_report", { run_id: id })).content[0].text).toContain("403 Forbidden");

    expect((await call(a, "approve_report", { run_id: id })).isError).toBeFalsy();
    await reaches(id, "published");
    expect(await record(id)).toMatchObject({ approver_id: admin.userId, published_at: expect.any(Date) });
    expect(await status(rep.tokens, id)).toMatchObject({ state: "published", finished: true });
    // A second approval changes nothing.
    expect((await call(a, "approve_report", { run_id: id })).content[0].text).toContain("is published");
  });

  it("lets an admin approve a report they started", async () => {
    const id = await start(a);
    await reaches(id, "awaiting_approval");
    await call(a, "approve_report", { run_id: id });
    await reaches(id, "published");
  });
});

describe("authority at run time", () => {
  it.each([
    ["demoted", demote, APPROVER_DEMOTED],
    ["removed", remove, APPROVER_LEFT],
  ])("publishes nothing when the approver is %s between approval and publish", async (label, change, reason) => {
    const approver = await join(`rep-approver-${label}`, "admin");
    const id = await start(a);
    await reaches(id, "awaiting_approval");
    const approvals = holdApprovals();
    expect((await call(approver.tokens, "approve_report", { run_id: id })).isError).toBeFalsy();
    expect(approvals.held).toEqual([{ id, event: { type: APPROVAL_EVENT, payload: { approverId: approver.who.userId } } }]);
    await change(approver.who);
    await approvals.release();
    await reaches(id, "refused");
    expect(await record(id)).toMatchObject({ reason, published_at: null, approver_id: null });
    expect(await status(a, id)).toMatchObject({ state: "refused", finished: true, report: null });
  });

  it("publishes nothing when the starter is removed while it waits", async () => {
    const rep = await join("rep-leaver", "member");
    const id = await start(rep.tokens);
    await reaches(id, "awaiting_approval");
    await remove(rep.who);
    await call(a, "approve_report", { run_id: id });
    await reaches(id, "refused");
    expect(await record(id)).toMatchObject({ reason: STARTER_LEFT, published_at: null });
  });

  it("reads nothing when the starter is removed before the run begins", async () => {
    const rep = await join("rep-early", "member");
    const create = env.SALES_REPORT.create.bind(env.SALES_REPORT);
    let held: Parameters<typeof create>[0];
    const spy = vi.spyOn(env.SALES_REPORT, "create").mockImplementation(async (options) => {
      held = options;
      return undefined as unknown as WorkflowInstance;
    });
    spies.push(spy);
    const id = await start(rep.tokens);
    await remove(rep.who);
    spy.mockRestore();
    await create(held!);
    await reaches(id, "refused");
    expect(await record(id)).toMatchObject({ reason: STARTER_LEFT, current_step: "check-starter" });
  });

  it("still publishes when the starter was only demoted, as any member may start a report", async () => {
    const starter = await join("rep-demoted-starter", "admin");
    const id = await start(starter.tokens);
    await reaches(id, "awaiting_approval");
    await demote(starter.who);
    await call(a, "approve_report", { run_id: id });
    await reaches(id, "published");
  });

  it("refuses an event naming another company's admin", async () => {
    const id = await start(a);
    await reaches(id, "awaiting_approval");
    await (await env.SALES_REPORT.get(id)).sendEvent({ type: APPROVAL_EVENT, payload: { approverId: other.userId } });
    await reaches(id, "refused");
  });
});

describe("failures and time limits", () => {
  it("retries a failed step and finishes", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read-month-03" }, new Error("Neon timeout"), 2);
    });
    const id = await start(a);
    await reaches(id, "awaiting_approval");
  });

  it("records the step that kept failing", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read-month-03" }, new Error("Neon timeout"), 4);
    });
    const id = await start(a);
    await reaches(id, "failed");
    const after = await status(a, id);
    expect(after).toMatchObject({ state: "failed", finished: true, currentStep: "read-month-03", report: null });
    expect(after.reason).toContain("read-month-03");
    expect(after.reason).not.toContain("Neon timeout");
  });

  it("expires a report nobody approves", async () => {
    await using runs = await introspectWorkflow(env.SALES_REPORT);
    await runs.modifyAll(async (m) => void (await m.forceEventTimeout({ name: "approval" })));
    const id = await start(a);
    await reaches(id, "expired");
    expect((await record(id)).reason).toBe(EXPIRED);
    expect((await call(a, "approve_report", { run_id: id })).content[0].text).toContain("is expired");
  });
});

describe("who may see and approve a run", () => {
  it("hides it from another company and from other members", async () => {
    const id = await start(a);
    await reaches(id, "awaiting_approval");
    const colleague = await join("rep-colleague", "member");
    for (const who of [b, colleague.tokens]) {
      expect((await call(who, "get_report_status", { run_id: id })).content[0].text).toContain("No report run");
    }
    expect((await call(b, "approve_report", { run_id: id })).content[0].text).toContain("No report run");
    expect((await call(colleague.tokens, "get_report_status")).isError).toBe(true);
    expect((await record(id)).status).toBe("awaiting_approval");
  });

  it("refuses a year that has not started", async () => {
    expect((await call(a, "start_sales_report", { year: 2100 })).content[0].text).toContain("Nothing was started");
  });
});

describe("compute", () => {
  it("adds the months in whole paisa and ranks by revenue", () => {
    const month = (paisa: number): Month => ({
      orders: 1,
      units: 2,
      paisa,
      products: [[1, "Tea", 1, 2, paisa]],
      customers: [[7, "Ali", 1, 2, paisa]],
    });
    const report = compute(2026, [month(10), month(20)]);
    expect(report.totals).toEqual({ orders: 2, units: 4, revenue: 0.3 });
    expect(report.products).toEqual([{ name: "Tea", orders: 2, units: 4, revenue: 0.3 }]);
    expect(report.months[1]!.month).toBe("2026-02");
  });
});
