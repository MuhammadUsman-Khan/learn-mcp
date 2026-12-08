// A real Postgres that the test run owns, started in a temporary folder and
// deleted afterwards (embedded-postgres, no install or Docker needed).
//
// It is set up like Neon, but stricter: the migrations run as an owner that is
// neither a superuser nor BYPASSRLS, so forced row-level security binds it, and
// the Worker signs in as stockroom_app. In "bypass" mode (npm run test:queries)
// the Worker gets the superuser instead, which skips every policy, so only the
// org_id filters in the queries keep companies apart.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { setAppPassword } from "../db/app-role";
import { migrate } from "../db/migrate";

declare module "vitest" {
  interface ProvidedContext {
    /** What the Worker's Hyperdrive binding connects to. */
    appUrl: string;
    /** The migration and seed role: owns the tables, obeys row-level security. */
    ownerUrl: string;
    /** The superuser, for checking what is really stored. */
    adminUrl: string;
    /** The same for the enterprise company's dedicated database. */
    entAppUrl: string;
    entOwnerUrl: string;
    entAdminUrl: string;
    bypass: boolean;
  }
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });

async function run<T>(connectionString: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export default async function setup(project: TestProject) {
  const folder = mkdtempSync(join(tmpdir(), "step07-pg-"));
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir: join(folder, "data"),
    port,
    user: "postgres",
    password: "local-test-only",
    // Deleted below instead: on Windows the files stay locked for a moment after the stop.
    persistent: true,
    initdbFlags: ["--encoding=UTF8"],
    onLog: () => {},
  });
  await server.initialise();
  await server.start();
  const teardown = async () => {
    await server.stop();
    rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  };
  try {
    const url = (user: string, database = "stockroom") =>
      `postgresql://${user}:local-test-only@127.0.0.1:${port}/${database}`;
    await run(url("postgres", "postgres"), async (client) => {
      await client.query(
        "CREATE ROLE stockroom_owner LOGIN PASSWORD 'local-test-only' CREATEROLE NOSUPERUSER NOBYPASSRLS",
      );
      await client.query("CREATE DATABASE stockroom OWNER stockroom_owner");
      await client.query("CREATE DATABASE stockroom_ent1 OWNER stockroom_owner");
    });
    const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));
    // The same migrations on both databases.
    for (const database of ["stockroom", "stockroom_ent1"]) {
      await run(url("stockroom_owner", database), async (client) => {
        const first = await migrate(client, directory);
        const second = await migrate(client, directory);
        if (!first.length || second.length) throw new Error("Migrations must apply exactly once");
      });
    }
    // One cluster here, so one role and password serves both databases.
    const appUrl = await run(url("stockroom_owner"), (client) => setAppPassword(client, url("stockroom_owner")));
    const entApp = new URL(appUrl);
    entApp.pathname = "/stockroom_ent1";
    const bypass = project.config.mode === "bypass";
    project.provide("appUrl", bypass ? url("postgres") : appUrl);
    project.provide("ownerUrl", url("stockroom_owner"));
    project.provide("adminUrl", url("postgres"));
    project.provide("entAppUrl", bypass ? url("postgres", "stockroom_ent1") : entApp.href);
    project.provide("entOwnerUrl", url("stockroom_owner", "stockroom_ent1"));
    project.provide("entAdminUrl", url("postgres", "stockroom_ent1"));
    project.provide("bypass", bypass);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
