// Every tenant database, by the name of the Hyperdrive binding that reaches it.
// The router and the setup scripts both read this list, so a database cannot be
// routed to without also being migrated. A new enterprise database is a line
// here, a binding in wrangler.jsonc and a git-ignored env file. No secrets here.
export const DATABASES = {
  HYPERDRIVE: { file: ".env.neon", devFile: ".env.neon.dev", stagingFile: ".env.neon.staging", config: "learn-mcp-step-20-shared" },
  HYPERDRIVE_ENT1: { file: ".env.neon.ent1", devFile: ".env.neon.ent1.dev", stagingFile: ".env.neon.ent1.staging", config: "learn-mcp-step-20-ent1" },
} as const;

export type DatabaseBinding = keyof typeof DATABASES;
export const BINDINGS = Object.keys(DATABASES) as [DatabaseBinding, ...DatabaseBinding[]];

/** The database of the shared tier, which also holds the tenants registry. */
export const SHARED: DatabaseBinding = "HYPERDRIVE";

/** The variable Wrangler reads for a binding's address in local development. */
export const localVariable = (binding: DatabaseBinding) =>
  `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
