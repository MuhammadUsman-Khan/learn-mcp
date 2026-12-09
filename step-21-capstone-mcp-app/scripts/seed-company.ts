// npm run db:neon:seed -- <company id> [--dataset hardware|grocery] [--file .env.neon]
// Adds sample suppliers, products and a starting stock count to one company.
import { parseArgs } from "node:util";
import { DATASETS, seedInventory, type Dataset } from "../db/seed-data.ts";
import { connect } from "./connect.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    dataset: { type: "string", default: "hardware" },
    file: { type: "string", default: ".env.neon" },
  },
});
const [orgId] = positionals;
if (!orgId || !DATASETS.includes(values.dataset as Dataset)) {
  console.error(`Usage: npm run db:neon:seed -- <company id> [--dataset ${DATASETS.join("|")}]`);
  process.exit(1);
}
const client = await connect(values.file);
try {
  await seedInventory(client, values.dataset as Dataset, orgId);
  console.log(`Added the ${values.dataset} dataset to company ${orgId}.`);
} finally {
  await client.end();
}
