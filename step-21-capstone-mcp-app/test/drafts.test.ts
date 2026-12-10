// Extra: Purchase-order drafts and per-user write limits in Durable Objects.
// One UserState Durable Object per person per company, named org:<orgId>:user:<userId>.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { savePurchaseOrder } from "../src/inventory";
import { openTenant, resolveTenant } from "../src/tenant/context";
import { userStateOf } from "../src/tenant/user-state";
import { DRAFT_LIFETIME_MS, WRITES_PER_MINUTE } from "../src/user-state";
import { sql } from "./database";
import { addStaff, call, makeCompany, type Company, type Tokens } from "./helpers";

let acme: Company, beta: Company;

beforeAll(async () => {
  acme = await makeCompany("draft-acme", "hardware");
  beta = await makeCompany("draft-beta", "grocery");
});

const view = async (who: Tokens) => (await call(who, "view_po_draft")).structuredContent;
const posBy = async (userId: string) =>
  (await sql("SELECT count(*)::int AS n FROM purchase_orders WHERE created_by = $1", [userId]))[0]!.n as number;
const object = (orgId: string, userId: string) => userStateOf({ orgId, userId });

const screws = { supplier: "Lahore Fasteners", product: "HW-001", quantity: 50 };
const bolts = { product: "HW-002", quantity: 20 };

describe("a purchase-order draft built over several calls", () => {
  it("collects lines, writes nothing to Neon until submitted, then creates one PO and empties", async () => {
    const staff = await addStaff(acme, "draft-rep");
    expect(await view(staff.tokens)).toMatchObject({ state: "empty", lines: [] });

    await call(staff.tokens, "add_to_po_draft", screws);
    await call(staff.tokens, "add_to_po_draft", bolts);
    // Same SKU replaces quantity instead of adding a duplicate line.
    await call(staff.tokens, "add_to_po_draft", { product: "HW-001", quantity: 80 });

    expect(await view(staff.tokens)).toMatchObject({
      supplier: "Lahore Fasteners",
      state: "open",
      lines: [
        { sku: "HW-001", quantity: 80 },
        { sku: "HW-002", quantity: 20 },
      ],
    });
    expect(await posBy(staff.browser.userId)).toBe(0);

    const saved = await call(staff.tokens, "submit_po_draft");
    expect(saved.isError, saved.content?.[0]?.text).toBeFalsy();
    expect(saved.structuredContent.created).toBe(true);
    expect(saved.structuredContent.order.lines).toHaveLength(2);
    expect(saved.structuredContent.order.status).toBe("pending_approval");
    expect(await posBy(staff.browser.userId)).toBe(1);
    expect(await view(staff.tokens)).toMatchObject({ state: "empty", lines: [] });

    const again = await call(staff.tokens, "submit_po_draft");
    expect(again.isError).toBe(true);
    expect(again.content[0].text).toContain("no draft");
    expect(await posBy(staff.browser.userId)).toBe(1);
  });

  it("refuses wrong supplier, mismatched product, or switching suppliers mid-draft", async () => {
    const staff = await addStaff(acme, "draft-careful");
    const bad = async (args: Record<string, unknown>) => {
      const reply = await call(staff.tokens, "add_to_po_draft", args);
      expect(reply.isError, JSON.stringify(args)).toBe(true);
      expect(reply.content[0].text).toMatch(/Nothing was (added|changed)/);
    };
    await bad(bolts); // no supplier yet
    await bad({ ...screws, supplier: "Nobody Ltd" });
    await bad({ ...screws, product: "HW-004" }); // Punjab Tools Co, not Lahore Fasteners
    await bad({ ...screws, product: "NO-SUCH-SKU" });
    expect(await view(staff.tokens)).toMatchObject({ state: "empty" });

    await call(staff.tokens, "add_to_po_draft", screws);
    await bad({ supplier: "Punjab Tools Co", product: "HW-004", quantity: 2 });
    expect((await view(staff.tokens)).lines).toHaveLength(1);

    await call(staff.tokens, "clear_po_draft");
    expect(await view(staff.tokens)).toMatchObject({ state: "empty" });
  });

  it("holds at most 20 products", async () => {
    const staff = await addStaff(acme, "draft-full");
    const state = object(acme.org, staff.browser.userId);
    for (let n = 1; n <= 20; n++) await state.add("Lahore Fasteners", { sku: `SKU-${n}`, quantity: 1 });
    expect(await state.add("Lahore Fasteners", { sku: "SKU-21", quantity: 1 })).toHaveProperty("refused");
    expect(await state.add("Lahore Fasteners", { sku: "SKU-1", quantity: 9 })).toHaveProperty("lines");
  });
});

describe("submitting only once", () => {
  async function tenantFor(userId: string, orgId: string) {
    return openTenant(env, await resolveTenant(env, userId, orgId));
  }

  it("recovers the same PO if the reply was lost after saving, and blocks edits meanwhile", async () => {
    const staff = await addStaff(acme, "draft-lost");
    await call(staff.tokens, "add_to_po_draft", screws);
    const draft = (await object(acme.org, staff.browser.userId).beginSubmit())!;
    const first = await savePurchaseOrder(
      await tenantFor(staff.browser.userId, acme.org),
      { supplier: draft.supplier, lines: draft.lines, note: "" },
      `draft:${staff.browser.userId}:${draft.id}`,
    );
    expect(first.created).toBe(true);
    expect(await view(staff.tokens)).toMatchObject({ state: "submitting" });
    expect((await call(staff.tokens, "add_to_po_draft", bolts)).content[0].text).toContain("being submitted");

    const retry = await call(staff.tokens, "submit_po_draft");
    expect(retry.structuredContent.order.po_no).toBe(first.order.po_no);
    expect(await posBy(staff.browser.userId)).toBe(1);
    expect(await view(staff.tokens)).toMatchObject({ state: "empty" });
  });

  it("records one PO for two simultaneous submits", async () => {
    const staff = await addStaff(acme, "draft-race");
    await call(staff.tokens, "add_to_po_draft", screws);
    await Promise.all([call(staff.tokens, "submit_po_draft"), call(staff.tokens, "submit_po_draft")]);
    expect(await posBy(staff.browser.userId)).toBe(1);
    expect(await view(staff.tokens)).toMatchObject({ state: "empty" });
  });
});

describe("isolation, expiry and write limit", () => {
  it("keeps drafts separate between colleagues and between companies", async () => {
    const one = await addStaff(acme, "draft-one");
    const two = await addStaff(acme, "draft-two");
    await call(one.tokens, "add_to_po_draft", screws);
    expect(await view(two.tokens)).toMatchObject({ state: "empty" });
    expect(await view(beta.tokens)).toMatchObject({ state: "empty" });
    // Even if another company sends forged ids, it never sees Acme's draft.
    expect((await call(beta.tokens, "view_po_draft", { orgId: acme.org, userId: one.browser.userId })).structuredContent).toMatchObject({ state: "empty" });
  });

  it("clears an abandoned draft when its 24-hour alarm fires", async () => {
    const staff = await addStaff(acme, "draft-expire");
    await call(staff.tokens, "add_to_po_draft", screws);
    const stub = object(acme.org, staff.browser.userId);
    // Backdate touched_at so the alarm sees it as expired.
    await runInDurableObject(stub, (instance) => {
      (instance as any).sql.exec("UPDATE draft SET touched_at = ?", Date.now() - DRAFT_LIFETIME_MS - 1000);
    });
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await view(staff.tokens)).toMatchObject({ state: "empty" });
  });

  it("enforces the per-person write rate limit", async () => {
    const staff = await addStaff(acme, "draft-busy");
    const stub = object(acme.org, staff.browser.userId);
    for (let i = 0; i < WRITES_PER_MINUTE; i++) expect((await stub.take()).ok).toBe(true);
    const refused = await call(staff.tokens, "add_to_po_draft", screws);
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toContain("writes a minute");
  });
});
