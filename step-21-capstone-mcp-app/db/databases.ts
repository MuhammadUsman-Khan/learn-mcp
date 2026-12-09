// Every tenant database, by the name of the Hyperdrive binding that reaches it.
// Stockroom Inventory has one shared database for every company: the enterprise
// tier (a dedicated database per customer) is an Extra this product leaves out,
// see NOTES.md. The list stays, so adding one later is a line here, a binding in
// wrangler.jsonc and a git-ignored env file. No secrets here.
export const DATABASES = {
  HYPERDRIVE: { file: ".env.neon", devFile: ".env.neon.dev", stagingFile: ".env.neon.staging", config: "learn-mcp-step-21-shared" },
} as const;

export type DatabaseBinding = keyof typeof DATABASES;
export const BINDINGS = Object.keys(DATABASES) as [DatabaseBinding, ...DatabaseBinding[]];

/** The database every company lives in. */
export const SHARED: DatabaseBinding = "HYPERDRIVE";

/** The variable Wrangler reads for a binding's address in local development. */
export const localVariable = (binding: DatabaseBinding) =>
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
