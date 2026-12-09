// Shared by the database scripts. The owner's connection string is read from a
// git-ignored file and is never printed or passed on the command line.
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import pg from "pg";

export function ownerUrl(file: string): string {
  let connectionString: string | undefined;
  try {
    connectionString = parseEnv(readFileSync(file, "utf8")).DATABASE_URL;
  } catch {
    throw new Error(`Cannot read ${file}. Copy .env.neon.example to ${file} and fill it in.`);
  }
  if (!connectionString || connectionString.includes("USER:PASSWORD")) {
    throw new Error(`Set DATABASE_URL in ${file}`);
  }
  return connectionString;
}

export async function connect(file: string): Promise<pg.Client> {
  const client = new pg.Client({ connectionString: ownerUrl(file) });
  client.on("error", (error) => console.error("postgres connection error:", error.message));
  await client.connect();
  // Say where the change goes, without the user name or password.
  console.log(`Connected to database "${client.database}" on ${client.host}`);
  return client;
}
