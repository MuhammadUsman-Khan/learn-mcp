// A throwaway Postgres with pgvector, for the tests and the eval. By default it
// is a Docker container (pgvector/pgvector) that is removed afterwards. CI gives
// its own service container in TEST_PG_URL (a superuser URL on this machine).
//
// It is set up like Neon, but stricter: the migrations run as an owner that is
// neither a superuser nor BYPASSRLS, so forced row-level security binds it.
//
// Node runs this file too (the eval), so imports name the .ts file.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { setAppPassword } from "../db/app-role.ts";
import { migrate } from "../db/migrate.ts";

const IMAGE = "pgvector/pgvector:pg18";
const PASSWORD = "local-test-only";
const DATABASES = ["stockroom", "stockroom_ent1"];

async function run<T>(connectionString: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  // A server that is still starting can drop the socket: the call reports it.
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8" }).trim();

function startContainer() {
  const name = `step11-pg-${randomUUID().slice(0, 8)}`;
  try {
    docker("run", "-d", "--rm", "--name", name, "-e", `POSTGRES_PASSWORD=${PASSWORD}`, "-p", "127.0.0.1::5432", IMAGE);
  } catch {
    throw new Error("The tests need Postgres with pgvector: start Docker, or set TEST_PG_URL.");
  }
  const address = docker("port", name, "5432/tcp").split("\n")[0]!;
  return {
    adminUrl: `postgresql://postgres:${PASSWORD}@${address}/postgres`,
    stop: () => void docker("rm", "-f", name),
  };
}

export async function startPostgres() {
  const given = process.env.TEST_PG_URL;
  // The setup drops its databases, so it must never be pointed at a real one.
  if (given && !["127.0.0.1", "localhost"].includes(new URL(given).hostname)) {
    throw new Error("TEST_PG_URL must be a throwaway server on this machine");
  }
  const server = given ? { adminUrl: given, stop: () => {} } : startContainer();
  try {
    const url = (user: string, database = "stockroom") => {
      const next = new URL(server.adminUrl);
      if (user !== "postgres") [next.username, next.password] = [user, PASSWORD];
      next.pathname = `/${database}`;
      return next.href;
    };
    const admin = url("postgres", "postgres");
    for (let attempt = 0; ; attempt++) {
      try {
        await run(admin, (client) => client.query("SELECT 1"));
        break;
      } catch (error) {
        if (attempt > 60) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    await run(admin, async (client) => {
      for (const database of DATABASES) await client.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
      const owner = await client.query("SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_owner'");
      if (!owner.rowCount) {
        await client.query(
          `CREATE ROLE stockroom_owner LOGIN PASSWORD '${PASSWORD}' CREATEROLE NOSUPERUSER NOBYPASSRLS`,
        );
      }
      for (const database of DATABASES) await client.query(`CREATE DATABASE ${database} OWNER stockroom_owner`);
    });
    const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));
    // The same migrations on both databases.
    for (const database of DATABASES) {
      // pgvector is not a "trusted" extension, so here a superuser adds it. On
      // Neon the owner can, and the migration's CREATE EXTENSION does it.
      await run(url("postgres", database), (client) => client.query("CREATE EXTENSION vector"));
      await run(url("stockroom_owner", database), async (client) => {
        const first = await migrate(client, directory);
        const second = await migrate(client, directory);
        if (!first.length || second.length) throw new Error("Migrations must apply exactly once");
      });
    }
    // One cluster here, so one role and password serves both databases.
    const appUrl = await run(url("stockroom_owner"), (client) => setAppPassword(client, url("stockroom_owner")));
    return { url, appUrl, stop: server.stop };
  } catch (error) {
    server.stop();
    throw error;
  }
}
