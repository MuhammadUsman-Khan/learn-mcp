import { Client, type QueryResultRow } from "pg";

/** Runs one fixed statement with parameters. There is no way to pass SQL in from a tool call. */
export type Query = <T extends QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;

/**
 * One connection per tool call (step 6 adds Hyperdrive, which makes this cheap),
 * inside a read-only transaction: even a wrong statement cannot change data.
 */
export async function readDatabase<T>(connectionString: string, work: (query: Query) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 10_000 });
  // Without a listener, a dropped connection is an unhandled error. The Workers
  // socket also reports "closed" when we close it ourselves, which is not news.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("postgres connection error:", error.message);
  });
  try {
    await client.connect();
    await client.query("BEGIN TRANSACTION READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const result = await work(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return result;
  } finally {
    closing = true;
    // Closing also ends a transaction that failed half way.
    await client.end().catch(() => {});
  }
}
