// npm run tenant:set -- <company id> HYPERDRIVE_ENT1   put a company in its own database
// npm run tenant:set -- <company id> HYPERDRIVE        back to the shared database
//
// Writes the registry in the shared database (.env.neon). Do it before the
// company has data: rows are not moved.
import { parseArgs } from "node:util";
import { BINDINGS, DATABASES, SHARED, type DatabaseBinding } from "../db/databases.ts";
import { setTenant } from "../db/set-tenant.ts";
import { connect } from "./connect.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { file: { type: "string", default: DATABASES[SHARED].file } },
});
const [orgId, binding] = positionals;
if (!orgId || !BINDINGS.includes(binding as DatabaseBinding)) {
  console.error(`Usage: npm run tenant:set -- <company id> ${BINDINGS.join("|")}`);
  process.exit(1);
}
const client = await connect(values.file);
try {
  await setTenant(client, orgId, binding as DatabaseBinding);
  console.log(`Company ${orgId} now uses ${binding}. Rows are not moved between databases.`);
} finally {
  await client.end();
}
