// npm run db:neon:seed -- <your company id> [--from demo-lahore] [--file .env.neon]
import { parseArgs } from "node:util";
import { copyCompany, DEMO_COMPANIES, type DemoCompany } from "../db/copy-company.ts";
import { connect } from "./connect.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: "string", default: "demo-karachi" },
    file: { type: "string", default: ".env.neon" },
  },
});
const [orgId] = positionals;
if (!orgId || !DEMO_COMPANIES.includes(values.from as DemoCompany)) {
  console.error(`Usage: npm run db:neon:seed -- <company id> [--from ${DEMO_COMPANIES.join("|")}]`);
  process.exit(1);
}
const client = await connect(values.file);
try {
  await copyCompany(client, values.from as DemoCompany, orgId);
  console.log(`Copied ${values.from} into company ${orgId}.`);
} finally {
  await client.end();
}
