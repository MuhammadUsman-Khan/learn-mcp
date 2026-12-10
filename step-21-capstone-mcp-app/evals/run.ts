// npm run evals                 both parts, against the staging server
// npm run evals -- --only choice|connector
//
// Part 1, choice only: fetches tools/list from the server and sends each of the
// 25 prompts in evals/prompts.json to the Claude API. Nothing is executed.
// Part 2, connector: runs the read-only prompts through the MCP connector so the
// server really answers. Widgets do not render over the raw API connector, so
// screens are verified manually in evals/manual.md.
//
// Needs, in .dev.vars (git-ignored) or environment:
//   ANTHROPIC_API_KEY=...
//   EVAL_MCP_URL=https://<staging server>/mcp
//   EVAL_MCP_TOKEN=<access token from MCP Inspector OAuth flow>
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

type Case = {
  id: number;
  role: "staff" | "manager";
  prompt: string;
  tool: string;
  args: Record<string, unknown>;
  widget: string | null;
  connector: boolean;
};
type Tool = { name: string; description?: string; inputSchema: object; annotations?: { readOnlyHint?: boolean } };
type Call = { name: string; input: Record<string, unknown> };

const file = new URL("../.dev.vars", import.meta.url);
if (existsSync(file)) process.loadEnvFile(file);
const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See the top of evals/run.ts.`);
  return value;
};
const { values } = parseArgs({ options: { only: { type: "string" } } });
const model = process.env.EVAL_MODEL ?? "claude-sonnet-5-5";
const url = need("EVAL_MCP_URL");
const token = need("EVAL_MCP_TOKEN");
const apiKey = need("ANTHROPIC_API_KEY");
const cases: Case[] = JSON.parse(readFileSync(new URL("prompts.json", import.meta.url), "utf8"));

const system = "You help the staff and manager of a small distributor manage inventory and purchase orders. Today is 2026-12-10.";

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

const matches = (expected: Record<string, unknown>, got: Record<string, unknown>) =>
  Object.entries(expected).every(([key, want]) =>
    typeof want === "string" ? String(got[key] ?? "").toLowerCase().includes(want.toLowerCase()) : got[key] === want,
  );

function judge(part: string, test: Case, calls: Call[]) {
  const call = part === "choice" ? calls[0] : (calls.find((c) => c.name === test.tool) ?? calls[0]);
  const pass = call?.name === test.tool && matches(test.args, call.input);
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
  const enabled = Object.fromEntries(
    tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => [t.name, { enabled: true }]),
  );
  for (const test of cases.filter((c) => c.connector)) {
    const content = await claude(
      {
        mcp_servers: [{ type: "url", url, name: "stockroom-inventory", authorization_token: token }],
        tools: [{ type: "mcp_toolset", mcp_server_name: "stockroom-inventory", default_config: { enabled: false }, configs: enabled }],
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
  new URL("results-automated.md", import.meta.url),
  `# Automated eval results

${new Date().toISOString()}, model \`${model}\`, ${passed} of ${results.length} passed.

| Part | # | Role | Prompt | Expected | Claude called | Result |
| - | - | - | - | - | - | - |
${results.map((r) => `| ${r.part} | ${r.test.id} | ${r.test.role} | ${cell(r.test.prompt)} | \`${r.test.tool}\` | ${cell(r.chose)} | ${r.pass ? "pass" : "FAIL"} |`).join("\n")}
`,
);
console.log(`${passed} of ${results.length} passed. Written to evals/results-automated.md`);

const { passRate } = JSON.parse(readFileSync(new URL("tools-baseline.json", import.meta.url), "utf8"));
const rate = results.length ? passed / results.length : 0;
const needed: number = passRate ?? 1;
console.log(`Pass rate ${rate.toFixed(3)}, needed ${needed.toFixed(3)}.`);
process.exitCode = rate >= needed ? 0 : 1;
