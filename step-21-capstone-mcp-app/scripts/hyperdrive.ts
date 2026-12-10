// npm run db:hyperdrive                             creates the HYPERDRIVE config
// npm run db:hyperdrive -- --binding HYPERDRIVE     explicit binding name
// npm run db:hyperdrive -- --staging                staging's own (name ends in -staging)
//
// Creates the Hyperdrive configs for the connector role, with query caching off,
// reading the connection strings from .env.app so they never reach your shell
// history. Wrangler prints each new config's id: put it in wrangler.jsonc.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseArgs, parseEnv } from "node:util";
import { BINDINGS, DATABASES, localVariable, type DatabaseBinding } from "../db/databases.ts";

const { values } = parseArgs({ options: { binding: { type: "string" }, staging: { type: "boolean", default: false } } });
if (values.binding && !BINDINGS.includes(values.binding as DatabaseBinding)) {
  throw new Error(`--binding must be one of ${BINDINGS.join(", ")}`);
}
const strings = parseEnv(readFileSync(values.staging ? ".env.app.staging" : ".env.app", "utf8"));
const targets = (values.binding ? [values.binding as DatabaseBinding] : BINDINGS).map((binding) => {
  const url = strings[localVariable(binding)];
  if (!url || new URL(url).username !== "stockroom_app") {
    throw new Error("Run `npm run db:app-password` (with --staging for staging) first. Hyperdrive must use stockroom_app, never the owner.");
  }
  return { binding, url };
});
for (const { binding, url } of targets) {
  console.log(`\n${binding}:`);
  const { status } = spawnSync(
    process.execPath,
    [
      "node_modules/wrangler/bin/wrangler.js",
      "hyperdrive",
      "create",
      DATABASES[binding].config + (values.staging ? "-staging" : ""),
      `--connection-string=${url}`,
      "--caching-disabled",
    ],
    { stdio: "inherit" },
  );
  if (status !== 0) process.exit(status ?? 1);
}
