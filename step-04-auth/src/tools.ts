import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { isAdmin, type Identity } from "./identity";
import {
  Category,
  Note,
  NoteSummary,
  listSummaries,
  readNote,
  removeNote,
  saveNote,
} from "./notes";

const NoteId = z.uuid().describe("The note's id, exactly as returned by list_notes or create_note");

function notFound(id: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: `No note has the id ${id}. Call list_notes to find the current ids, then try again.`,
      },
    ],
  };
}

export function registerNoteTools(
  server: McpServer,
  kv: KVNamespace,
  who: Identity,
): void {
  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List sales account notes (titles and customers, not the full text). Use to see what has been noted about customers or to find a note's id before reading or deleting it.",
      inputSchema: z.object({
        // Some clients send an empty string for a field left blank.
        category: z.union([Category, z.literal("")]).optional().describe("Only notes of this kind"),
        limit: z.number().int().min(1).max(50).default(20).describe("Notes per page"),
        cursor: z.string().max(512).optional().describe("nextCursor from the previous page"),
      }),
      outputSchema: z.object({ notes: z.array(NoteSummary), nextCursor: z.string().optional() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ category, limit, cursor }) => {
      const page = await listSummaries(kv, who, limit, cursor || undefined);
      // Filtering happens after paging, so a page can be short while more remain.
      const notes = category ? page.notes.filter((n) => n.category === category) : page.notes;
      const lines = notes.map((n) => `- ${n.title} (${n.customer}, ${n.category}) id: ${n.id}`);
      if (page.nextCursor) lines.push(`More notes remain: pass cursor "${page.nextCursor}".`);
      return {
        content: [{ type: "text", text: lines.join("\n") || "No notes found." }],
        structuredContent: { ...page, notes },
      };
    },
  );

  server.registerTool(
    "get_note",
    {
      title: "Read one account note",
      description:
        "Read the full text of one account note by its id. Call list_notes first if you only know the customer or title.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({ note: Note }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await readNote(kv, who, id);
      if (!note) return notFound(id);
      return {
        content: [{ type: "text", text: `${note.title} (${note.customer})\n${note.body}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "create_note",
    {
      title: "Save a new account note",
      description:
        'Save a new note about a customer, such as a call, visit, email or follow-up task. Use when the user says to note, record, log or remember something about a customer.',
      inputSchema: z.object({
        customer: z.string().trim().min(1).max(100).describe("Customer or company the note is about"),
        title: z.string().trim().min(1).max(120).describe("Short summary of the note"),
        body: z.string().trim().min(1).max(4000).describe("The full note"),
        category: Category.describe("call, visit, email, or task for a follow-up to do"),
      }),
      outputSchema: z.object({ note: Note }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async (input) => {
      const note = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
      await saveNote(kv, who, note);
      return {
        content: [{ type: "text", text: `Saved "${note.title}" for ${note.customer}. id: ${note.id}` }],
        structuredContent: { note },
      };
    },
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its id. Use only when the user clearly asks to delete or remove a note.",
      inputSchema: z.object({ id: NoteId }),
      outputSchema: z.object({ deletedId: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ id }) => {
      const note = await readNote(kv, who, id);
      if (!note) return notFound(id);
      await removeNote(kv, who, id);
      return {
        content: [{ type: "text", text: `Deleted "${note.title}" (${note.customer}).` }],
        structuredContent: { deletedId: id },
      };
    },
  );
}

export function registerCompanyTools(server: McpServer, db: D1Database, who: Identity): void {
  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company with their email and role. Only company admins may use it. It cannot look at any other company.",
      inputSchema: z.object({}), // no company or user id, ever
      outputSchema: z.object({
        members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was read from the member table for this request.
      if (!isAdmin(who.role)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "403 Forbidden: only a company admin can list members. Ask your company admin for this list.",
            },
          ],
        };
      }
      const { results } = await db
        .prepare(
          `SELECT u.name, u.email, m.role FROM member m JOIN "user" u ON u.id = m.userId
           WHERE m.organizationId = ? ORDER BY m.createdAt LIMIT 100`,
        )
        .bind(who.orgId)
        .all<{ name: string; email: string; role: string }>();
      const lines = results.map((m) => `- ${m.name} <${m.email}>: ${m.role}`);
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        structuredContent: { members: results },
      };
    },
  );
}
