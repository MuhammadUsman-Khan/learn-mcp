// Embeds one company's sample policies and product descriptions and stores them.
// Used by `npm run embed` and the eval.
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { forTenant } from "../src/db.ts";
import type { Embedder } from "../src/search/embed.ts";
import { passageText, productText, splitRules } from "../src/search/passages.ts";
import { replaceDocument, vectorValue } from "../src/search/store.ts";

export async function loadCompany(connectionString: string, embedder: Embedder, orgId: string, policies: string) {
  const folder = fileURLToPath(new URL(`../policies/${policies}/`, import.meta.url));
  const tenant = { connectionString, orgId };
  const done = { documents: 0, passages: 0, products: 0 };
  for (const name of readdirSync(folder).filter((f) => f.endsWith(".md")).sort()) {
    const passages = splitRules(readFileSync(folder + name, "utf8"));
    if ("refused" in passages) throw new Error(`${policies}/${name}: ${passages.refused}`);
    const vectors = await embedder.embed(passages.map((p) => passageText(name, p.content)));
    await forTenant(tenant, (query) => replaceDocument(query, orgId, name, passages, vectors), "write");
    done.documents++;
    done.passages += passages.length;
  }
  const products = await forTenant(tenant, (query) =>
    query<{ id: string; name: string; description: string }>(
      "SELECT product_id AS id, name, description FROM products WHERE org_id = $1 AND description IS NOT NULL",
      [orgId],
    ),
  );
  const vectors = await embedder.embed(products.map((p) => productText(p.name, p.description)));
  await forTenant(
    tenant,
    async (query) => {
      for (const [i, product] of products.entries()) {
        await query("UPDATE products SET description_embedding = $3::vector WHERE org_id = $1 AND product_id = $2", [
          orgId,
          product.id,
          vectorValue(vectors[i]!),
        ]);
      }
    },
    "write",
  );
  done.products = products.length;
  return done;
}
