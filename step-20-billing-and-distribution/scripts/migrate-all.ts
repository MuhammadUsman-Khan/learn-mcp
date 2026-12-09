// npm run db:migrate:all            every tenant database (the list is db/databases.ts)
// npm run db:migrate:all -- --dev   the dev branches
// npm run db:migrate:all -- --staging
//
// All files are read before anything changes. A failure stops the run with a
// non-zero exit: fix it and run again, applied migrations are skipped.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BINDINGS, DATABASES } from "../db/databases.ts";
import { migrate } from "../db/migrate.ts";
import { connect, ownerUrl } from "./connect.ts";

const { values } = parseArgs({
  options: { dev: { type: "boolean", default: false }, staging: { type: "boolean", default: false } },
});
if (values.dev && values.staging) throw new Error("Choose --dev or --staging, not both.");
const targets = BINDINGS.map((binding) => ({ binding, file: DATABASES[binding][values.dev ? "devFile" : values.staging ? "stagingFile" : "file"] }));
const places = targets.map(({ file }) => {
  const url = new URL(ownerUrl(file));
  return `${url.hostname.replace("-pooler", "")}${url.pathname}`;
});
if (new Set(places).size !== places.length) {
  throw new Error("Two env files point at the same database. A dedicated company needs its own.");
}
for (const { binding, file } of targets) {
  console.log(`${binding} (${file})`);
  const client = await connect(file);
  try {
    const applied = await migrate(client, fileURLToPath(new URL("../db/migrations", import.meta.url)));
    console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Already up to date.");
  } finally {
    await client.end();
  }
}
