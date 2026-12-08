// npm run db:neon:migrate            (reads .env.neon)
// npm run db:neon:migrate -- --file .env.dev
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { migrate } from "../db/migrate.ts";
import { connect } from "./connect.ts";

const { values } = parseArgs({ options: { file: { type: "string", default: ".env.neon" } } });
const client = await connect(values.file);
try {
  const applied = await migrate(client, fileURLToPath(new URL("../db/migrations", import.meta.url)));
  console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Already up to date.");
} finally {
  await client.end();
}
