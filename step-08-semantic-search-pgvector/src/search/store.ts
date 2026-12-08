// The search SQL, shared by the tools, `npm run embed` and the eval, so what is
// measured is what runs. Every statement filters on org_id: row-level security
// is the second guard. Node runs this file too, so it imports types only.
import type { Query } from "../db.ts";
import type { Embedder } from "./embed.ts";
import type { Passage } from "./passages.ts";

/**
 * The lowest similarity accepted. One embedder's scores say nothing about
 * another's, so each has its own.
 *
 * bge-m3: a starting value, NOT yet measured. Run `npm run eval:retrieval` with
 * the real model and set it inside the gap that run prints.
 */
export const THRESHOLDS: Record<Embedder["kind"], { policy: number; product: number }> = {
  "bge-m3": { policy: 0.5, product: 0.45 },
  test: { policy: 0.2, product: 0.15 },
};

export const vectorValue = (vector: number[]) => `[${vector.join(",")}]`;

export type Found = { document: string; line: number; content: string; similarity: number };

/** The nearest passages of one company, closest first, whatever their score. */
export async function nearestPassages(query: Query, orgId: string, vector: number[], limit = 3): Promise<Found[]> {
  // Keeps reading the index until enough rows pass row-level security.
  await query("SET LOCAL hnsw.iterative_scan = strict_order");
  return query<Found>(
    `SELECT d.name AS document, p.line, p.content, (1 - (p.embedding <=> $2::vector))::float8 AS similarity
     FROM policy_passages p
     JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1
     ORDER BY p.embedding <=> $2::vector
     LIMIT $3`,
    [orgId, vectorValue(vector), limit],
  );
}

export type Product = {
  product: string;
  category: string;
  list_price: number;
  description: string;
  similarity: number;
};

export function nearestProducts(query: Query, orgId: string, vector: number[], limit = 5): Promise<Product[]> {
  return query<Product>(
    `SELECT p.name AS product, c.name AS category, p.list_price::float8 AS list_price, p.description,
            (1 - (p.description_embedding <=> $2::vector))::float8 AS similarity
     FROM products p
     JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
     WHERE p.org_id = $1 AND p.description_embedding IS NOT NULL
     ORDER BY p.description_embedding <=> $2::vector
     LIMIT $3`,
    [orgId, vectorValue(vector), limit],
  );
}

/** How many rules the company's document has now. 0 if it has no such document. */
export async function ruleCount(query: Query, orgId: string, name: string): Promise<number> {
  const [row] = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM policy_passages p
     JOIN policy_documents d ON d.org_id = p.org_id AND d.document_id = p.document_id
     WHERE p.org_id = $1 AND d.name = $2`,
    [orgId, name],
  );
  return row!.n;
}

/**
 * Puts one document in place of any earlier version. Call it inside one write
 * transaction: the upsert locks the document row, so two writers take turns.
 */
export async function replaceDocument(
  query: Query,
  orgId: string,
  name: string,
  passages: Passage[],
  vectors: number[][],
): Promise<void> {
  const [document] = await query<{ id: string }>(
    `INSERT INTO policy_documents (org_id, name) VALUES ($1, $2)
     ON CONFLICT (org_id, name) DO UPDATE SET updated_at = now()
     RETURNING document_id AS id`,
    [orgId, name],
  );
  await query("DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2", [orgId, document!.id]);
  const rows = passages.map((p, i) => ({ ...p, embedding: vectorValue(vectors[i]!) }));
  await query(
    `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
     SELECT $1, $2, x.line, x.content, x.embedding::vector
     FROM json_to_recordset($3) AS x(line int, content text, embedding text)`,
    [orgId, document!.id, JSON.stringify(rows)],
  );
}

export const MAX_DOCUMENTS = 50;

/** Whether adding a document of this name would pass the company's limit. Replacing never does. */
export async function documentsFull(query: Query, orgId: string, name: string): Promise<boolean> {
  const [row] = await query<{ n: number; exists: boolean }>(
    `SELECT count(*)::int AS n, coalesce(bool_or(name = $2), false) AS exists
     FROM policy_documents WHERE org_id = $1`,
    [orgId, name],
  );
  return !row!.exists && row!.n >= MAX_DOCUMENTS;
}
