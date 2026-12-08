// npm run db:app-password                                      (.env.neon -> .env.app)
// npm run db:app-password -- --file .env.neon.dev --out .env   (for `npm run dev`)
//
// Gives stockroom_app a new password on that branch and writes its connection
// string to a git-ignored file. Nothing secret is printed.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { setAppPassword } from "../db/app-role.ts";
import { connect, ownerUrl } from "./connect.ts";

const { values } = parseArgs({
  options: { file: { type: "string", default: ".env.neon" }, out: { type: "string", default: ".env.app" } },
});
// The two names git ignores that this script may write.
if (values.out !== ".env" && values.out !== ".env.app") throw new Error("--out must be .env.app or .env");
const url = ownerUrl(values.file);
// Hyperdrive and local development both need the direct address, not Neon's pooler.
if (new URL(url).hostname.includes("-pooler")) {
  throw new Error(`Use the direct connection string in ${values.file} (turn "Connection pooling" off).`);
}
const client = await connect(values.file);
try {
  const appUrl = await setAppPassword(client, url);
  const name = "CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE";
  const kept = existsSync(values.out)
    ? readFileSync(values.out, "utf8").split(/\r?\n/).filter((line) => line && !line.startsWith(`${name}=`))
    : [];
  writeFileSync(values.out, [...kept, `${name}=${appUrl}`, ""].join("\n"));
  console.log(`New password for stockroom_app. Its connection string is in ${values.out}.`);
} finally {
  await client.end();
}
