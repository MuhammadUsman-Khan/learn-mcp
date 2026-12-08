// The step 2 and 3 behaviour, now behind sign-in.
import { beforeAll, describe, expect, it } from "vitest";
import { Browser, callTool, createNote, listIds, mockClientMetadata, note, rpc, type Tokens } from "./helpers";

let me: Tokens;

beforeAll(async () => {
  mockClientMetadata();
  me = await (await new Browser("rep").signUp()).connect();
});

const read = (uri: string) => rpc(me, "resources/read", { uri }, uri);
const getPrompt = (args: Record<string, string>) =>
  rpc(me, "prompts/get", { name: "summarize_notes", arguments: args }, "summarize_notes");

describe("notes tools", () => {
  it("creates, lists, reads and deletes a note", async () => {
    const id = await createNote(me, "Wants a price list");
    expect(await listIds(me)).toContain(id);
    expect((await callTool(me, "get_note", { id })).result.structuredContent.note.body).toContain("price list");
    expect((await callTool(me, "delete_note", { id })).result.structuredContent.deletedId).toBe(id);
    expect((await callTool(me, "get_note", { id })).result.isError).toBe(true);
  });

  it("tells the model what to do when a note is missing", async () => {
    const reply = await callTool(me, "delete_note", { id: crypto.randomUUID() });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0].text).toContain("list_notes");
  });

  it("filters by category and rejects an unknown one", async () => {
    await createNote(me, "A call");
    expect((await callTool(me, "list_notes", { category: "visit" })).result.structuredContent.notes).toEqual([]);
    const bad = await callTool(me, "create_note", { ...note("x"), category: "gossip" });
    expect(bad.error ?? bad.result.isError).toBeTruthy();
  });

  it("treats blank optional arguments as not given", async () => {
    const id = await createNote(me, "Blank filters");
    const reply = await callTool(me, "list_notes", { category: "", cursor: "", limit: 50 });
    expect(reply.result.structuredContent.notes.map((n: any) => n.id)).toContain(id);
  });

  it("takes no company or user id anywhere", async () => {
    const tools = (await rpc(me, "tools/list")).result.tools;
    const inputs = tools.flatMap((t: any) => Object.keys(t.inputSchema.properties ?? {}));
    const prompts = (await rpc(me, "prompts/list")).result.prompts;
    const args = prompts.flatMap((p: any) => p.arguments.map((a: any) => a.name));
    for (const name of [...inputs, ...args]) expect(name).not.toMatch(/org|company|user|tenant|member/i);
  });
});

describe("note resources", () => {
  it("lists a note, reads it, drops it once deleted, and marks answers private", async () => {
    const id = await createNote(me, "Resource note");
    const uri = `note://${id}`;
    const listed = (await rpc(me, "resources/list")).result;
    expect(listed.resources.map((r: any) => r.uri)).toContain(uri);
    expect(listed.cacheScope).toBe("private");
    const found = (await read(uri)).result;
    expect(found.contents[0].text).toContain("Body of Resource note");
    expect(found.cacheScope).toBe("private");
    await callTool(me, "delete_note", { id });
    expect((await read(uri)).error.message).toContain("not found");
  });

  it("offers the template and refuses an id that is not a uuid", async () => {
    const templates = (await rpc(me, "resources/templates/list")).result.resourceTemplates;
    expect(templates[0].uriTemplate).toBe("note://{id}");
    expect((await read("note://anything")).error).toBeTruthy();
  });

  // One notification bus is shared by all callers, so the server announces nothing.
  it("does not offer list-changed notifications", async () => {
    const { capabilities } = (await rpc(me, "server/discover")).result;
    expect(capabilities.resources.listChanged).toBe(false);
    expect(capabilities.tools.listChanged).toBe(false);
    expect(capabilities.prompts.listChanged).toBe(false);
  });
});

describe("summarize_notes prompt", () => {
  it("treats a blank tag as no tag, as claude.ai sends it", async () => {
    expect((await getPrompt({ tag: "" })).result.messages[0].content.text).toContain("1. Call list_notes.");
  });

  it("points at the tools, narrows to a tag and rejects an unknown one", async () => {
    expect((await getPrompt({})).result.messages[0].content.text).toContain("list_notes");
    expect((await getPrompt({ tag: "visit" })).result.messages[0].content.text).toContain('category "visit"');
    expect((await getPrompt({ tag: "gossip" })).error).toBeTruthy();
  });
});
