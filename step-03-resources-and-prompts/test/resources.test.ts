import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { registerNoteTools } from "../src/tools";

const VERSION = "2026-07-28";

type Send = (request: Request) => Promise<Response>;
const toWorker: Send = (request) => exports.default.fetch(request);

function buildRequest(method: string, params: Record<string, unknown>, name?: string) {
  return new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      host: "localhost",
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": VERSION,
      "mcp-method": method,
      ...(name ? { "mcp-name": name } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": VERSION,
          "io.modelcontextprotocol/clientInfo": { name: "test", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
}

async function rpc(
  method: string,
  params: Record<string, unknown> = {},
  name?: string,
  send = toWorker,
) {
  const text = await (await send(buildRequest(method, params, name))).text();
  const json = text.startsWith("{") ? text : text.split("data: ")[1];
  if (!json) throw new Error(`Unexpected reply: ${text}`);
  return JSON.parse(json);
}

const callTool = (name: string, args: Record<string, unknown>) =>
  rpc("tools/call", { name, arguments: args }, name);
const read = (uri: string) => rpc("resources/read", { uri }, uri);
const getPrompt = (args: Record<string, string>) =>
  rpc("prompts/get", { name: "summarize_notes", arguments: args }, "summarize_notes");

const sample = {
  customer: "Karachi Foods",
  title: "Wants a price list",
  body: "Called Ali. Send the price list on Friday.",
  category: "call",
};

describe("note resources", () => {
  it("offers the note://{id} template", async () => {
    const reply = await rpc("resources/templates/list");
    expect(reply.result.resourceTemplates[0].uriTemplate).toBe("note://{id}");
  });

  it("lists a created note, reads it back, and drops it once deleted", async () => {
    const { id } = (await callTool("create_note", sample)).result.structuredContent.note;
    const uri = `note://${id}`;
    const uris = async () =>
      (await rpc("resources/list")).result.resources.map((r: { uri: string }) => r.uri);

    expect(await uris()).toContain(uri);
    expect((await read(uri)).result.contents[0].text).toContain(sample.body);

    await callTool("delete_note", { id });
    expect(await uris()).not.toContain(uri);
    expect((await read(uri)).error.message).toContain("not found");
  });

  it("refuses an id that is not a uuid", async () => {
    expect((await read("note://anything")).error).toBeTruthy();
  });
});

// The live stream is checked with curl (see NOTES.md): in the test runtime, one
// request cannot be read while another writes to it. This checks the trigger.
describe("list-changed trigger", () => {
  it("fires when a note is created or deleted, and not on a read or a failed delete", async () => {
    let fired = 0;
    const handler = createMcpHandler(() => {
      const server = new McpServer({ name: "test", version: "1.0.0" });
      registerNoteTools(server, env.NOTES, () => fired++);
      return server;
    });
    const call = (name: string, args: Record<string, unknown>) =>
      rpc("tools/call", { name, arguments: args }, name, (request) => handler.fetch(request));

    const { id } = (await call("create_note", sample)).result.structuredContent.note;
    expect(fired).toBe(1);
    await call("get_note", { id });
    expect(fired).toBe(1);
    await call("delete_note", { id });
    expect(fired).toBe(2);
    await call("delete_note", { id });
    expect(fired).toBe(2);
  });
});

describe("summarize_notes prompt", () => {
  it("treats a blank tag as no tag, as claude.ai sends it", async () => {
    const reply = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "" } }, "summarize_notes");
    expect(reply.result.messages[0].content.text).toContain("1. Call list_notes.");
  });

  it("is listed with an optional tag", async () => {
    const [prompt] = (await rpc("prompts/list")).result.prompts;
    expect(prompt.name).toBe("summarize_notes");
    expect(prompt.arguments[0]).toMatchObject({ name: "tag", required: false });
  });

  it("points the model at the notes tools and resources", async () => {
    const { text } = (await getPrompt({})).result.messages[0].content;
    expect(text).toContain("list_notes");
    expect(text).toContain("note://{id}");
  });

  it("narrows to a tag and rejects an unknown one", async () => {
    const { text } = (await getPrompt({ tag: "visit" })).result.messages[0].content;
    expect(text).toContain('category "visit"');
    expect((await getPrompt({ tag: "gossip" })).error).toBeTruthy();
  });
});
