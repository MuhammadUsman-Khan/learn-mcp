import { z } from "zod";
import type { Identity } from "./identity";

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

// Every key starts with the caller's company and user, and every function builds
// it from the verified Identity. An id from the model only ever fills the end.
const prefix = ({ orgId, userId }: Identity) => `org:${orgId}:user:${userId}:note:`;
const key = (who: Identity, id: string) => prefix(who) + id;

export async function saveNote(kv: KVNamespace, who: Identity, note: Note): Promise<void> {
  const { body: _body, ...summary } = note;
  // The summary is copied into key metadata, so listing needs no extra reads.
  await kv.put(key(who, note.id), JSON.stringify(note), { metadata: summary });
}

export async function readNote(kv: KVNamespace, who: Identity, id: string): Promise<Note | null> {
  const stored = await kv.get(key(who, id), "json");
  return stored === null ? null : Note.parse(stored);
}

export async function removeNote(kv: KVNamespace, who: Identity, id: string): Promise<void> {
  await kv.delete(key(who, id));
}

export async function listSummaries(
  kv: KVNamespace,
  who: Identity,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const own = prefix(who);
  const page = await kv.list<NoteSummary>({ prefix: own, limit, cursor });
  // The cursor comes from the model, so the prefix is checked again on the way out.
  const notes = page.keys.flatMap((k) => (k.name.startsWith(own) && k.metadata ? [k.metadata] : []));
  return page.list_complete ? { notes } : { notes, nextCursor: page.cursor };
}
