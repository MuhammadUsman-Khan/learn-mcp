import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

const VERSION = "2026-07-28";

async function callTool(name: string, args: Record<string, unknown>, id = 1) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": VERSION,
      "mcp-method": "tools/call",
      "mcp-name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: {
        name,
        arguments: args,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  const text = await response.text();
  // The reply is either plain JSON or one server-sent event.
  const json = text.startsWith("{") ? text : text.split("data: ")[1];
  if (!json) throw new Error(`Unexpected reply ${response.status}: ${text}`);
  const parsed = JSON.parse(json);
  return parsed;
}

describe("tools", () => {
  it("keeps 20 concurrent greet calls apart", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `Person-${i}`);
    const replies = await Promise.all(names.map((name, i) => callTool("greet", { name }, i + 1)));
    replies.forEach((reply, i) => {
      expect(reply.id).toBe(i + 1);
      expect(reply.result.structuredContent.greeting).toBe(
        `Hello, Person-${i}! Welcome to Stockroom.`,
      );
    });
  });

  it("returns the time in the requested zone", async () => {
    const reply = await callTool("get_time", { timezone: "Asia/Karachi" });
    expect(reply.result.structuredContent.timezone).toBe("Asia/Karachi");
  });

  it("explains an unknown time zone instead of crashing", async () => {
    const reply = await callTool("get_time", { timezone: "Mars/Olympus" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("IANA");
  });

  it("rejects an empty name", async () => {
    const reply = await callTool("greet", { name: "   " });
    // Check the reason, so an unrelated failure cannot make this pass.
    expect(JSON.stringify(reply)).toContain("name");
    expect(reply.error ?? reply.result.isError).toBeTruthy();
    expect(JSON.stringify(reply)).not.toContain("Welcome to Stockroom");
  });
});
