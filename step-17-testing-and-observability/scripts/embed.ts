// npm run embed -- <company id> --from demo-karachi [--file .env.neon]
//
// Loads policies/<from>/ for the company, replacing documents of the same name,
// and embeds its product descriptions. For the enterprise company use
// --file .env.neon.ent1. Seed its sales data first (npm run db:neon:seed).
import { parseArgs } from "node:util";
import { DEMO_COMPANIES, type DemoCompany } from "../db/copy-company.ts";
import { loadCompany } from "../db/load-policies.ts";
import { ownerUrl } from "./connect.ts";
import { scriptEmbedder } from "./embedder.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { from: { type: "string" }, file: { type: "string", default: ".env.neon" } },
});
const [orgId] = positionals;
if (!orgId || !/^[A-Za-z0-9_-]+$/.test(orgId) || !DEMO_COMPANIES.includes(values.from as DemoCompany)) {
  console.error(`Usage: npm run embed -- <company id> --from ${DEMO_COMPANIES.join("|")} [--file .env.neon]`);
  process.exit(1);
}
const embedder = scriptEmbedder();
// Test vectors in a real database would make the deployed search return nonsense.
if (embedder.kind === "test") throw new Error("Unset EMBEDDER: real databases take real embeddings only.");
const url = ownerUrl(values.file);
console.log(`Target: database "${new URL(url).pathname.slice(1)}" on ${new URL(url).hostname}`);
const done = await loadCompany(url, embedder, orgId, values.from!);
console.log(`Company ${orgId}: ${done.documents} documents, ${done.passages} rules, ${done.products} products.`);
if (!done.products) console.log("No products with descriptions: seed the sales data and run this again.");
