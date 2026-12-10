// npm run db:app-password             production database (.env.neon -> .env.app)
// npm run db:app-password -- --dev    dev branch (.env.neon.dev -> .env) for `npm run dev`
// npm run db:app-password -- --staging    staging branch (.env.neon.staging -> .env.app.staging)
// npm run db:app-password -- --binding HYPERDRIVE    explicit binding name
//
// Gives stockroom_app a new password there and writes its connection string to a
// git-ignored file. Nothing secret is printed. A new password stops an existing
// Hyperdrive config until the config is given the new string.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { setAppPassword } from "../db/app-role.ts";
import { BINDINGS, DATABASES, localVariable, type DatabaseBinding } from "../db/databases.ts";
import { connect, ownerUrl } from "./connect.ts";

const { values } = parseArgs({
  options: { dev: { type: "boolean", default: false }, binding: { type: "string" }, staging: { type: "boolean", default: false } },
});
if (values.dev && values.staging) throw new Error("Choose --dev or --staging, not both.");
if (values.binding && !BINDINGS.includes(values.binding as DatabaseBinding)) {
  throw new Error(`--binding must be one of ${BINDINGS.join(", ")}`);
}
const out = values.dev ? ".env" : values.staging ? ".env.app.staging" : ".env.app";
for (const binding of values.binding ? [values.binding as DatabaseBinding] : BINDINGS) {
  const file = DATABASES[binding][values.dev ? "devFile" : values.staging ? "stagingFile" : "file"];
  const url = ownerUrl(file);
  // Hyperdrive and local development both need the direct address, not Neon's pooler.
  if (new URL(url).hostname.includes("-pooler")) {
    throw new Error(`Use the direct connection string in ${file} (turn "Connection pooling" off).`);
  }
  const client = await connect(file);
  try {
    const appUrl = await setAppPassword(client, url);
    const name = localVariable(binding);
    const kept = existsSync(out)
      ? readFileSync(out, "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith(`${name}=`))
      : [];
    writeFileSync(out, [...kept, `${name}=${appUrl}`, ""].join("\n"));
    console.log(`New password for stockroom_app. The ${binding} connection string is in ${out}.`);
  } finally {
    await client.end();
  }
}
