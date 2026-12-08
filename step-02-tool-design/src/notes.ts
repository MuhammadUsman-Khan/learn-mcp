import { z } from "zod";

// Storage lives here so the tool definitions stay about what the model sees.

export const Category = z.enum(["call", "visit", "email", "task"]);

export const NoteSummary = z.object({
  id: z.string(),
  title: z.string(),
  customer: z.string(),
  category: Category,
  createdAt: z.string(),
});

export const Note = NoteSummary.extend({ body: z.string() });
export type Note = z.infer<typeof Note>;
export type NoteSummary = z.infer<typeof NoteSummary>;

const PREFIX = "note:";
const key = (id: string) => PREFIX + id;

export async function saveNote(kv: KVNamespace, note: Note): Promise<void> {
  const { body: _body, ...summary } = note;
  // The summary is copied into key metadata, so listing needs no extra reads.
  await kv.put(key(note.id), JSON.stringify(note), { metadata: summary });
}

export async function readNote(kv: KVNamespace, id: string): Promise<Note | null> {
  const stored = await kv.get(key(id), "json");
  return stored === null ? null : Note.parse(stored);
}

export async function removeNote(kv: KVNamespace, id: string): Promise<void> {
  await kv.delete(key(id));
}

export async function listSummaries(
  kv: KVNamespace,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const page = await kv.list<NoteSummary>({ prefix: PREFIX, limit, cursor });
  const notes = page.keys.flatMap((k) => (k.metadata ? [k.metadata] : []));
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}
