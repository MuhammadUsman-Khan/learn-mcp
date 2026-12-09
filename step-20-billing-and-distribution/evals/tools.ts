// npm run evals                 both parts, against the staging server (costs a little)
// npm run evals -- --only choice|connector
//
// Part 1, choice only: the tool definitions come from the server's tools/list and
// each prompt goes to the Claude API with them. Nothing is run.
// Part 2, connector: a few read-only prompts with the server attached through the
// MCP connector. Those tools really run. Only read-only tools are enabled, and the
// connector returns no widgets, so widgets are checked by hand (evals/manual.md).
//
// Needs, in .dev.vars (git-ignored):
//   ANTHROPIC_API_KEY=...
//   EVAL_MCP_URL=https://<staging server>/mcp
//   EVAL_MCP_TOKEN=<an access token for it, from the MCP Inspector's OAuth flow>
//
// npm run evals:dashboard       the 20 dashboard intents (dashboard.json): the
//                               tool and, for show_dashboard, its parts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

type Case = { id: number; prompt: string; tool: string; args: Record<string, unknown>; connector: boolean; parts?: string[] };
type Tool = { name: string; description?: string; inputSchema: object; annotations?: { readOnlyHint?: boolean } };
type Call = { name: string; input: Record<string, unknown> };

const file = new URL("../.dev.vars", import.meta.url);
if (existsSync(file)) process.loadEnvFile(file);
const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See the top of evals/tools.ts.`);
  return value;
};
const { values } = parseArgs({ options: { only: { type: "string" }, set: { type: "string" } } });
const model = process.env.EVAL_MODEL ?? "claude-sonnet-5-5";
const dashboard = values.set === "dashboard";
const url = need("EVAL_MCP_URL");
const token = need("EVAL_MCP_TOKEN");
const apiKey = need("ANTHROPIC_API_KEY");
const cases: Case[] = JSON.parse(readFileSync(new URL(dashboard ? "dashboard.json" : "prompts.json", import.meta.url), "utf8"));

// The date is fixed, so "last month" means the same on every run.
const system = "You help the staff of a small distributor with their sales. Today is 2026-12-08.";

async function listTools(): Promise<Tool[]> {
  const version = "2026-07-28";
  const response = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
      "mcp-method": "tools/list",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/list",
      params: {
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "evals", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`tools/list failed with HTTP ${response.status}. Is the token still valid?`);
  return JSON.parse(body.startsWith("{") ? body : body.split("data: ")[1]!).result.tools;
}

async function claude(body: object, beta?: string): Promise<{ type: string; name?: string; input?: any }[]> {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "x-api-key": apiKey,
      "anthropic-version": "2026-10-21",
      "content-type": "application/json",
      ...(beta ? { "anthropic-beta": beta } : {}),
    },
    body: JSON.stringify({ model, max_tokens: 2048, system, ...body }),
  });
  const reply = (await response.json()) as any;
  if (!response.ok) throw new Error(`Claude API ${response.status}: ${reply.error?.message}`);
  return reply.content;
}

/** Strings must contain the expected text (any case); other values must be equal. */
const matches = (expected: Record<string, unknown>, got: Record<string, unknown>) =>
  Object.entries(expected).every(([key, want]) =>
    typeof want === "string" ? String(got[key] ?? "").toLowerCase().includes(want.toLowerCase()) : got[key] === want,
  );

function judge(part: string, test: Case, calls: Call[]) {
  // Choice: the first call is the choice. Connector: the tool may look something up first.
  const call = part === "choice" ? calls[0] : (calls.find((c) => c.name === test.tool) ?? calls[0]);
  // Every expected part must be there. An extra part is not a failure.
  const types: string[] = (call?.input.parts as { type: string }[] | undefined)?.map((p) => p.type) ?? [];
  const pass =
    call?.name === test.tool && matches(test.args, call.input) && (test.parts ?? []).every((p) => types.includes(p));
  const chose = calls.map((c) => `${c.name} ${JSON.stringify(c.input)}`).join("; ") || "no tool";
  console.log(`${pass ? "pass" : "FAIL"} ${part} #${test.id} ${test.tool} -> ${chose}`);
  return { part, test, pass, chose };
}

const tools = await listTools();
const results: ReturnType<typeof judge>[] = [];

if (values.only !== "connector") {
  const definitions = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  for (const test of cases) {
    const content = await claude({ tools: definitions, messages: [{ role: "user", content: test.prompt }] });
    const calls = content.filter((b) => b.type === "tool_use").map((b) => ({ name: b.name!, input: b.input }));
    results.push(judge("choice", test, calls));
  }
}

if (values.only !== "choice") {
  // Everything off, then only what the server itself marks read-only.
  const enabled = Object.fromEntries(
    tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => [t.name, { enabled: true }]),
  );
  for (const test of cases.filter((c) => c.connector)) {
    const content = await claude(
      {
        mcp_servers: [{ type: "url", url, name: "stockroom", authorization_token: token }],
        tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom", default_config: { enabled: false }, configs: enabled }],
        messages: [{ role: "user", content: test.prompt }],
      },
      "mcp-client-2025-11-20",
    );
    const calls = content.filter((b) => b.type === "mcp_tool_use").map((b) => ({ name: b.name!, input: b.input }));
    results.push(judge("connector", test, calls));
  }
}

const passed = results.filter((r) => r.pass).length;
const cell = (s: string) => s.replaceAll("\n", " ").replaceAll("|", "\\|").slice(0, 200);
writeFileSync(
  new URL(dashboard ? "results-dashboard.md" : "results-automated.md", import.meta.url),
  `# Automated eval results

${new Date().toISOString()}, model \`${model}\`, ${passed} of ${results.length} passed.

| Part | # | Prompt | Expected | Claude called | Result |
| - | - | - | - | - | - |
${results.map((r) => `| ${r.part} | ${r.test.id} | ${cell(r.test.prompt)} | \`${r.test.tool}\` | ${cell(r.chose)} | ${r.pass ? "pass" : "FAIL"} |`).join("\n")}
`,
);
console.log(`${passed} of ${results.length} passed. Written to evals/${dashboard ? "results-dashboard.md" : "results-automated.md"}`);
// The release gate: the pass rate may not drop below the recorded baseline.
// With no baseline recorded yet, every prompt has to pass.
const { passRate } = JSON.parse(readFileSync(new URL("tools-baseline.json", import.meta.url), "utf8"));
const rate = results.length ? passed / results.length : 0;
// The baseline was measured on the other set, so the dashboard set must pass whole.
const needed: number = dashboard ? 1 : (passRate ?? 1);
console.log(`Pass rate ${rate.toFixed(3)}, needed ${needed.toFixed(3)}.`);
process.exitCode = rate >= needed ? 0 : 1;
