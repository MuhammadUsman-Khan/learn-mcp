// npm run db:hyperdrive
//
// Creates the Hyperdrive config for the connector role, with query caching off,
// reading the connection string from .env.app so it never reaches your shell
// history. Wrangler prints the new config's id: put it in wrangler.jsonc.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

const url = parseEnv(readFileSync(".env.app", "utf8")).CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
if (!url || new URL(url).username !== "stockroom_app") {
  throw new Error("Run `npm run db:app-password` first. Hyperdrive must use stockroom_app, never the owner.");
}
const { status } = spawnSync(
  process.execPath,
  [
    "node_modules/wrangler/bin/wrangler.js",
    "hyperdrive",
    "create",
    "learn-mcp-step-06",
    `--connection-string=${url}`,
    "--caching-disabled",
  ],
  { stdio: "inherit" },
);
process.exit(status ?? 1);
