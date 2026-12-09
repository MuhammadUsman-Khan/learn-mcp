// What a tool call leaves behind (the log line and the audit row), and checks on
// the tool list that the evals and ARCHITECTURE.md depend on.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import prompts from "../evals/prompts.json";
import { endingOf } from "../src/audit";
import { errorType } from "../src/observe";
import { failed, UNAVAILABLE } from "../src/reply";
import { sql } from "./database";
import { Browser, callOnce, mockClientMetadata, rpc, type Tokens } from "./helpers";

let admin: Browser, member: Browser;
let company: string;
let a: Tokens, m: Tokens;
let tools: any[]; // any: untyped JSON from tools/list

beforeAll(async () => {
  mockClientMetadata();
  admin = await new Browser("obs-admin").signUp();
  member = await new Browser("obs-member").signUp();
  company = await admin.createCompany("Observed");
  await member.addTo(admin, company);
  a = await admin.connect(company);
  m = await member.connect(company);
  tools = (await rpc(a, "tools/list")).result.tools;
});
afterEach(() => void vi.restoreAllMocks());

/** The structured tool_call lines written while `work` runs, and all other output as text. */
async function logged(work: () => Promise<unknown>) {
  const calls: Record<string, unknown>[] = [];
  const everything: string[] = [];
  const spies = (["log", "error"] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation((...parts) => {
      everything.push(JSON.stringify(parts));
      if ((parts[0] as { event?: string })?.event === "tool_call") calls.push(parts[0]);
    }),
  );
  await work();
  spies.forEach((spy) => spy.mockRestore());
  return { calls, everything: everything.join("\n") };
}

describe("the log line of a tool call", () => {
  it("says who, for which company, which tool, how long and how it ended", async () => {
    const { calls } = await logged(() => callOnce(m, "get_company_settings"));
    expect(calls).toEqual([
      {
        event: "tool_call",
        org: `org:${company}`,
        userId: member.userId,
        requestId: expect.any(String),
        tool: "get_company_settings",
        outcome: "ok",
        errorType: null,
        ms: expect.any(Number),
      },
    ]);
  });

  it("names the person who called, and the error type of a refusal", async () => {
    const { calls } = await logged(() => callOnce(m, "list_company_members"));
    expect(calls[0]).toMatchObject({ userId: member.userId, outcome: "refused", errorType: "tool_refused" });
    const rows = await sql("SELECT outcome FROM audit_log WHERE org_id = $1 AND user_id = $2 AND tool = $3", [
      company,
      member.userId,
      "list_company_members",
    ]);
    expect(rows).toEqual([{ outcome: "refused" }]);
  });

  it("never carries arguments or results", async () => {
    const { everything } = await logged(async () => {
      await callOnce(a, "search_sales_policy", { question: "private-question-4711" });
      await callOnce(a, "invite_member", { email: "private-person@example.com" });
    });
    expect(everything).not.toContain("private-question-4711");
    expect(everything).not.toContain("private-person");
    expect(everything).not.toContain(admin.email);
  });

  it("classifies replies and errors without quoting messages", () => {
    expect(endingOf({ content: [] })).toEqual({ outcome: "ok", errorType: null });
    expect(endingOf({ resultType: "input_required" }).outcome).toBe("confirmation_asked");
    expect(endingOf(failed("Limit of 5 reads a minute reached."))).toMatchObject({ outcome: "rate_limited" });
    expect(endingOf(failed(`${UNAVAILABLE} Nothing was saved.`))).toEqual({
      outcome: "error",
      errorType: "database_unavailable",
    });
    expect(errorType(Object.assign(new Error("Key (email)=(x@y.z) exists"), { code: "23505" }))).toBe("23505");
    expect(errorType(new TypeError("secret text"))).toBe("TypeError");
  });
});

describe("the tool list", () => {
  const ID = /^(org|organization|company|tenant|user|member)_?id$/i;

  it("takes no company or user id anywhere in an input schema", () => {
    const names: string[] = [];
    const walk = (node: unknown) => {
      if (!node || typeof node !== "object") return;
      names.push(...Object.keys((node as { properties?: object }).properties ?? {}));
      Object.values(node).forEach(walk);
    };
    tools.forEach((tool) => walk(tool.inputSchema));
    expect(names.length).toBeGreaterThan(20);
    expect(names.filter((name) => ID.test(name))).toEqual([]);
  });

  it("has 30 eval prompts that name real tools, arguments and widgets", () => {
    expect(prompts).toHaveLength(30);
    for (const test of prompts) {
      const tool = tools.find((t) => t.name === test.tool);
      expect(tool, `#${test.id} ${test.tool}`).toBeDefined();
      for (const key of Object.keys(test.args)) {
        expect(Object.keys(tool.inputSchema.properties ?? {}), `#${test.id}`).toContain(key);
      }
      const uri: string | undefined = tool._meta?.ui?.resourceUri;
      expect(uri?.replace(/^ui:\/\/stockroom\/(.*)-v\d+\.html$/, "$1") ?? null, `#${test.id}`).toBe(test.widget);
    }
  });

  it("keeps every tool that writes out of the connector eval", () => {
    const run = prompts.filter((test) => test.connector);
    expect(run.length).toBeGreaterThan(0);
    for (const test of run) {
      expect(tools.find((t) => t.name === test.tool).annotations.readOnlyHint, test.tool).toBe(true);
    }
  });
});
