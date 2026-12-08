import { ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Identity } from "./identity";
import { listSummaries, readNote, type Note, type NoteSummary } from "./notes";

// resources/list in this SDK has no paging for templates, so the list is capped
// to stay small. Notes past the cap can still be read by their URI.
const MAX_LISTED = 100;

const noteUri = (id: string) => `note://${id}`;

async function listNoteResources(kv: KVNamespace, who: Identity) {
  const notes: NoteSummary[] = [];
  let cursor: string | undefined;
  // KV can return a short or empty page while more keys remain, so follow the cursor.
  do {
    const page = await listSummaries(kv, who, MAX_LISTED - notes.length, cursor);
    notes.push(...page.notes);
    cursor = page.nextCursor;
  } while (cursor && notes.length < MAX_LISTED);

  return {
    resources: notes.map((n) => ({
      uri: noteUri(n.id),
      // The customer comes first, so a rep can pick out one account's notes.
      name: `${n.customer}: ${n.title}`,
      // Without its own title, every note shows the template title "Account note".
      title: `${n.customer}: ${n.title}`,
      description: `${n.category} note, ${n.createdAt.slice(0, 10)}`,
      mimeType: "text/plain",
    })),
  };
}

// An attached resource arrives on its own, so it says who and when it is about.
function asText(note: Note): string {
  return [
    note.title,
    `Customer: ${note.customer}`,
    `Category: ${note.category}`,
    `Created: ${note.createdAt}`,
    "",
    note.body,
  ].join("\n");
}

export function registerNoteResources(server: McpServer, kv: KVNamespace, who: Identity): void {
  server.registerResource(
    "note",
    new ResourceTemplate("note://{id}", { list: () => listNoteResources(kv, who) }),
    {
      title: "Account note",
      description: "The full text of one sales account note",
      mimeType: "text/plain",
      // The answer depends on who asks, so no shared cache may keep it.
      cacheHint: { cacheScope: "private" },
    },
    async (uri, { id }) => {
      // The URI is caller input, so it is checked before it becomes a KV key.
      const parsed = z.uuid().safeParse(id);
      const note = parsed.success ? await readNote(kv, who, parsed.data) : null;
      if (!note) throw new ResourceNotFoundError(uri.href);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: asText(note) }] };
    },
  );
}
