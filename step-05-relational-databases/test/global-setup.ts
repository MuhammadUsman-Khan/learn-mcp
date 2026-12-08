// A real Postgres that the test run owns. By default one is started in a
// temporary folder and deleted afterwards (embedded-postgres, no install or
// Docker needed). Set TEST_DATABASE_URL to use another server, such as a Neon
// branch made for the run: a throwaway database is created there and dropped.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import type { TestProject } from "vitest/node";
import { migrate } from "../db/migrate";

declare module "vitest" {
  interface ProvidedContext {
    databaseUrl: string;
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

async function startLocal() {
  const folder = mkdtempSync(join(tmpdir(), "step05-pg-"));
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
  return {
    url: `postgresql://postgres:local-test-only@127.0.0.1:${port}/postgres`,
    stop: async () => {
      await server.stop();
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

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
  const given = process.env.TEST_DATABASE_URL;
  const server = given ? { url: given, stop: async () => {} } : await startLocal();
  // Always a new database, so the tests never touch existing data.
  const name = `step05_test_${Date.now()}`;
  const teardown = async () => {
    await run(server.url, (c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
    await server.stop();
  };
  try {
    await run(server.url, (c) => c.query(`CREATE DATABASE ${name}`));
    const url = new URL(server.url);
    url.pathname = `/${name}`;
    const directory = fileURLToPath(new URL("../db/migrations", import.meta.url));
    await run(url.href, async (client) => {
      const first = await migrate(client, directory);
      const second = await migrate(client, directory);
      if (!first.length || second.length) throw new Error("Migrations must apply exactly once");
    });
    project.provide("databaseUrl", url.href);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
