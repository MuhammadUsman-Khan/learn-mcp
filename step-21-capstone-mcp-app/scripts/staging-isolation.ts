// npm run check:isolation     the cross-tenant check against a deployed server
//
// Read-only. Two access tokens for two different companies, and for each company
// a SKU that only it has (for example HW-001 vs GR-101). Each company must find
// its own SKU and none of the other's. Complements the local test suites. Needs:
//   EVAL_MCP_URL, EVAL_MCP_TOKEN (company A), ISOLATION_TOKEN_B (company B),
//   ISOLATION_SKU_A, ISOLATION_SKU_B
import { existsSync } from "node:fs";

const file = new URL("../.dev.vars", import.meta.url);
if (existsSync(file)) process.loadEnvFile(file);
const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set. See the top of scripts/staging-isolation.ts.`);
  return value;
};
const url = need("EVAL_MCP_URL");
const a = { token: need("EVAL_MCP_TOKEN"), sku: need("ISOLATION_SKU_A") };
const b = { token: need("ISOLATION_TOKEN_B"), sku: need("ISOLATION_SKU_B") };
const version = "2026-07-28";

async function call(token: string | null, name: string, args: object) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": version,
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientInfo": { name: "isolation-check", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const body = await response.text();
  if (!token) return { status: response.status, result: undefined };
  if (!response.ok) throw new Error(`${name} failed with HTTP ${response.status}. Is the token still valid?`);
  const message = JSON.parse(body.startsWith("{") ? body : body.split("data: ")[1]!);
  // A failed call must not read as "found nothing".
  if (!message.result || message.result.isError) throw new Error(`${name} returned an error.`);
  return { status: response.status, result: message.result.structuredContent };
}

const company = async (token: string): Promise<string> =>
  (await call(token, "list_my_companies", {})).result.companies.find((c: { current: boolean }) => c.current).shortId;
const stockMatches = async (token: string, sku: string): Promise<number> =>
  (await call(token, "list_stock", { search: sku })).result.items.length;

let failures = 0;
const expect = (ok: boolean, what: string) => {
  console.log(`${ok ? "pass" : "FAIL"} ${what}`);
  if (!ok) failures++;
};

expect((await call(null, "list_stock", {})).status === 401, "a call with no token is refused");
expect((await company(a.token)) !== (await company(b.token)), "the two tokens are for different companies");
expect((await stockMatches(a.token, a.sku)) > 0, "company A finds its own SKU");
expect((await stockMatches(b.token, b.sku)) > 0, "company B finds its own SKU");
expect((await stockMatches(a.token, b.sku)) === 0, "company A finds none of company B's SKUs");
expect((await stockMatches(b.token, a.sku)) === 0, "company B finds none of company A's SKUs");
process.exitCode = failures ? 1 : 0;
