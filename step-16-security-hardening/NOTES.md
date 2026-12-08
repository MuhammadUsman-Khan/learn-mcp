Live MCP URL: https://learn-mcp-step-16.muhammadusman-khan.workers.dev/mcp

# Step 16 notes

The threat model, fixes and tests are in [SECURITY.md](SECURITY.md). Not deployed yet.

## Setup by hand

1. Neon: create branch `step-16` from `step-15`. Put its connection strings in the git-ignored `.env.neon*` files, then `npm run db:migrate:all` (applies `016_audit_log.sql`).
2. Hyperdrive: `npm run db:app-password`, `npm run db:hyperdrive` (creates `learn-mcp-step-16-shared` and `-ent1`, query caching off), and put the ids in `wrangler.jsonc`.
3. `npx wrangler d1 create learn-mcp-step-16-auth`, put the id in `wrangler.jsonc`, then `npm run db:migrate`.
4. `npx wrangler kv namespace create learn-mcp-step-16-settings`, put the id in `wrangler.jsonc`.
5. `npx wrangler queues create` for `learn-mcp-step-16-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`.
6. `npx wrangler secret put BETTER_AUTH_SECRET` and `npx wrangler secret put CONFIRMATION_KEY` (two different random values).
7. `npm run deploy`. For local work, copy `.dev.vars.example` to `.dev.vars` with fresh values.

## Reflection



