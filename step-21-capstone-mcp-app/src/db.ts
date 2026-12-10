import { Client, type QueryResultRow } from "pg";

// The only file that opens a database connection.

/** Runs one fixed statement with parameters. There is no way to pass SQL in from a tool call. */
export type Query = <T extends QueryResultRow>(sql: string, params?: unknown[]) => Promise<T[]>;

export type TenantContext = {
  /** From the Hyperdrive binding. It signs in as stockroom_app. */
  connectionString: string;
  /** From the verified token, never from tool input. */
  orgId: string;
};

/** The SQLSTATE only: a database message or detail can quote row values. */
export const errorCode = (error: unknown) => (error as { code?: string }).code ?? "no code";

type Trace = <T>(name: string, attributes: Record<string, string>, work: () => Promise<T>) => Promise<T>;

// The Worker plugs in its tracer (index.ts). The scripts under db/ and evals/ run
// this file in Node, where there is none, so the default only runs the work.
let trace: Trace = (_name, _attributes, work) => work();
export const traceDatabase = (tracer: Trace) => void (trace = tracer);

/**
 * One transaction for one company. set_config(..., true) lasts until the
 * transaction ends, so a pooled connection never carries a company to the next
 * call, and row-level security shows only this company's rows.
 *
 * A new client per call: Hyperdrive keeps the real connections open and pooled.
 */
export function forTenant<T>(
  tenant: TenantContext,
  work: (query: Query) => Promise<T>,
  mode: "read" | "write" = "read",
): Promise<T> {
  // The company only: no SQL and no parameters go into a trace.
  return trace("db.transaction", { org: `org:${tenant.orgId}`, mode }, () => transaction(tenant, work, mode));
}

async function transaction<T>(
  { connectionString, orgId }: TenantContext,
  work: (query: Query) => Promise<T>,
  mode: "read" | "write",
): Promise<T> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
  // Without a listener, a dropped connection is an unhandled error. The Workers
  // socket also reports "closed" when we close it ourselves, which is not news.
  let closing = false;
  client.on("error", (error) => {
    if (!closing) console.error("postgres connection error:", errorCode(error));
  });
  try {
    await client.connect();
    await client.query(mode === "read" ? "BEGIN READ ONLY" : "BEGIN");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL search_path = inventory");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work(async (sql, params) => (await client.query(sql, params)).rows);
    await client.query("COMMIT");
    return result;
  } finally {
    closing = true;
    // Closing without a COMMIT rolls the whole transaction back.
    await client.end().catch(() => {});
  }
}

/**
 * The company a Stripe id was recorded for, or null. For the webhook only, which
 * has no company yet: the policy shows the one row with this id, and only the
 * company comes back. Everything after it runs through forTenant.
 */
export async function companyOfStripeRef(connectionString: string, ref: string): Promise<string | null> {
  const client = new Client({ connectionString, connectionTimeoutMillis: 15_000 });
  client.on("error", () => {});
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    await client.query("SET LOCAL statement_timeout = '10s'");
    await client.query("SET LOCAL search_path = inventory");
    await client.query("SELECT set_config('app.stripe_ref', $1, true)", [ref]);
    const { rows } = await client.query<{ org_id: string }>("SELECT org_id FROM stripe_refs WHERE ref = $1", [ref]);
    await client.query("COMMIT");
    return rows[0]?.org_id ?? null;
  } finally {
    await client.end().catch(() => {});
  }
}
