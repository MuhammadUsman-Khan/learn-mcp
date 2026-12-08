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

const sample = {
  customer: "Karachi Foods",
  title: "Wants a price list",
  body: "Called Ali. Send the price list on Friday.",
  category: "call",
};

describe("notes tools", () => {
  it("creates, lists, reads and deletes a note", async () => {
    const created = await callTool("create_note", sample);
    const { id } = created.result.structuredContent.note;

    const listed = await callTool("list_notes", {});
    expect(listed.result.structuredContent.notes.map((n: { id: string }) => n.id)).toContain(id);

    const read = await callTool("get_note", { id });
    expect(read.result.structuredContent.note.body).toBe(sample.body);

    const deleted = await callTool("delete_note", { id });
    expect(deleted.result.structuredContent.deletedId).toBe(id);

    const gone = await callTool("get_note", { id });
    expect(gone.result.isError).toBe(true);
  });

  it("tells the model what to do when a note is missing", async () => {
    const reply = await callTool("delete_note", { id: crypto.randomUUID() });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
  });

  it("filters by category", async () => {
    await callTool("create_note", sample);
    const reply = await callTool("list_notes", { category: "visit" });
    expect(reply.result.structuredContent.notes).toEqual([]);
  });

  it("rejects a category outside the list", async () => {
    const reply = await callTool("create_note", { ...sample, category: "gossip" });
    expect(JSON.stringify(reply)).toContain("category");
    expect(reply.error ?? reply.result.isError).toBeTruthy();
  });
});
