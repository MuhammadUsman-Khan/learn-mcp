// A company's life through the tools: invite, accept, remove, and which company
// a connection works in.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { BASE, Browser, callTool, mockClientMetadata, type Tokens } from "../helpers";

let ann: Browser, otto: Browser;
let org: string, other: string;
let a: Tokens, o: Tokens;

beforeAll(async () => {
  mockClientMetadata();
  ann = await new Browser("life-ann").signUp();
  otto = await new Browser("life-otto").signUp();
  org = await ann.createCompany("North");
  other = await otto.createCompany("South");
  a = await ann.connect(org);
  o = await otto.connect(other);
});

const call = async (who: Tokens, name: string, args: Record<string, unknown> = {}) =>
  (await callTool(who, name, args)).result;
const idOf = (result: any) => new URL(result.structuredContent.link).searchParams.get("invite")!;
const accept = (who: Browser, invitationId: string) =>
  who.post("/api/auth/organization/accept-invitation", { invitationId });
const memberOf = async (who: Browser) => (await who.companies()).map((c) => c.id);

describe("invite_member", () => {
  it("makes a link that only the invited, verified email can use", async () => {
    const nora = await new Browser("life-nora").signUp();
    const made = await call(a, "invite_member", { email: nora.email.toUpperCase() });
    expect(made.structuredContent).toMatchObject({ email: nora.email, role: "member" });
    expect(made.structuredContent.link.startsWith(`${BASE}/company?invite=`)).toBe(true);
    const id = idOf(made);
    // Asking again gives the same invitation, not a second one.
    expect(idOf(await call(a, "invite_member", { email: nora.email }))).toBe(id);

    expect((await accept(nora, id)).status).toBe(403); // not verified
    expect((await accept(otto, id)).status).toBe(403); // another person
    await otto.verifyEmail();
    expect((await accept(otto, id)).status).toBe(403); // verified, still another email
    expect(await memberOf(nora)).not.toContain(org);

    await nora.verifyEmail();
    expect((await accept(nora, id)).status).toBe(200);
    expect(await memberOf(nora)).toContain(org);
    expect((await call(a, "invite_member", { email: nora.email })).isError).toBe(true);
  });

  it("invites into the caller's own company, with member or admin only", async () => {
    const made = await call(o, "invite_member", { email: "life-guest@example.com", organizationId: org });
    const row = await env.DB.prepare("SELECT organizationId, role, inviterId FROM invitation WHERE id = ?")
      .bind(idOf(made))
      .first();
    expect(row).toEqual({ organizationId: other, role: "member", inviterId: otto.userId });
    const owner = await callTool(a, "invite_member", { email: "x@example.com", role: "owner" });
    expect(owner.error ?? owner.result.isError).toBeTruthy();
    expect(await env.DB.prepare("SELECT 1 FROM invitation WHERE role = 'owner'").first()).toBeNull();
  });
});

describe("remove_member", () => {
  it("asks first, then removes and cancels the person's invitations", async () => {
    const pia = await new Browser("life-pia").signUp();
    await pia.addTo(ann, org);
    const tokens = await pia.connect(org);
    const asked = await call(a, "remove_member", { email: pia.email });
    expect(asked.structuredContent).toEqual({ email: pia.email, role: "member", removed: false });
    expect((await call(tokens, "list_my_companies")).isError).toBeFalsy();

    expect((await call(a, "remove_member", { email: pia.email, confirm: true })).structuredContent.removed).toBe(true);
    expect(await memberOf(pia)).not.toContain(org);
    // Invited back, the old refresh token stays dead.
    await pia.addTo(ann, org);
    expect((await pia.refresh(tokens)).status).toBe(400);
  });

  it("keeps the caller, and cannot touch another company", async () => {
    const self = await call(a, "remove_member", { email: ann.email, confirm: true });
    expect(self.isError).toBe(true);
    const theirs = await call(a, "remove_member", { email: otto.email, confirm: true });
    const nobody = await call(a, "remove_member", { email: "nobody@example.com", confirm: true });
    expect(theirs).toEqual(nobody);
    expect(await memberOf(otto)).toContain(other);
    expect(await memberOf(ann)).toContain(org);
  });
});

describe("list_my_companies", () => {
  it("lists only the caller's companies and marks this connection's", async () => {
    const quin = await new Browser("life-quin").signUp();
    await quin.addTo(ann, org);
    await quin.addTo(otto, other);
    for (const [choice, name] of [
      [org, "North"],
      [other, "South"],
    ] as const) {
      const { companies, howToSwitch } = (await call(await quin.connect(choice), "list_my_companies"))
        .structuredContent;
      expect(companies.map((c: any) => c.name).sort()).toEqual(["North", "Personal", "South"]);
      expect(companies.filter((c: any) => c.current).map((c: any) => c.name)).toEqual([name]);
      expect(howToSwitch).toContain("connect it again");
    }
    const mine = (await call(a, "list_my_companies")).structuredContent.companies;
    expect(mine.map((c: any) => c.name)).not.toContain("South");
  });
});
