Live MCP URL: https://learn-mcp-step-16.muhammadusman-khan.workers.dev/mcp

# Step 16 notes

The threat model, fixes and tests are in [SECURITY.md](SECURITY.md).

## Setup by hand

1. Neon: create branch `step-16` from `step-15`. Put its connection strings in the git-ignored `.env.neon*` files, then `npm run db:migrate:all` (applies `016_audit_log.sql`).
2. Hyperdrive: `npm run db:app-password`, `npm run db:hyperdrive` (creates `learn-mcp-step-16-shared` and `-ent1`, query caching off), and put the ids in `wrangler.jsonc`.
3. `npx wrangler d1 create learn-mcp-step-16-auth`, put the id in `wrangler.jsonc`, then `npm run db:migrate`.
4. `npx wrangler kv namespace create learn-mcp-step-16-settings`, put the id in `wrangler.jsonc`.
5. `npx wrangler queues create` for `learn-mcp-step-16-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`.
6. `npx wrangler secret put BETTER_AUTH_SECRET` and `npx wrangler secret put CONFIRMATION_KEY` (two different random values).
7. `npm run deploy`. For local work, copy `.dev.vars.example` to `.dev.vars` with fresh values.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and 10 D1 databases, and all 10 of each were already in use after step 13. As in steps 14 and 15, both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) with the purely additive migration `016_audit_log.sql` applied to step 11's shared Neon branch, and `DB` reuses step 13's auth D1 database (`learn-mcp-step-13-auth`, identical `0001_auth.sql` schema) with the shared `BETTER_AUTH_SECRET` while keeping distinct `iss`/`aud` claims per step URL and a distinct random `CONFIRMATION_KEY` secret for step 16. The cached CIMD `oauthClient` row for Claude was updated to allow `sales:write` alongside `sales` and `offline_access`. The settings KV namespace (`learn-mcp-step-16-settings`), all four queues (`learn-mcp-step-16-order-imports`, `-dlq`, `learn-mcp-step-16-events`, `-dlq`), the cron trigger (`*/5 * * * *`), and the Workflow (`learn-mcp-step-16-sales-report`) are this step's own.

## Client support, checked 10 December 2026

- **Claude (web): works.** Connected with both `sales` and `sales:write` scopes. `list_orders` returned the five newest orders (`claude.png`), `update_company_settings` triggered the HMAC-sealed confirmation guard before updating `sales_threshold` to `2000` (`claude-2.png`), a malformed report ID was rejected early by strict Zod schema validation (`claude-3.png`), unauthenticated and invalid Bearer requests returned HTTP `401`, and `public.audit_log` in Neon recorded `list_orders` (`ok`) and `update_company_settings` (`confirmation_asked`, then `ok`) with no arguments or secrets.
- **ChatGPT (custom MCP server): works (verified 10 December 2026).** Connected with OAuth (`sales` + `sales:write`), rendered the `Orders` widget (`chatgpt.png`), stopped at the two-call HMAC confirmation guard before updating `sales_threshold` to `2500` after approval (`chatgpt-2.png`), and rejected a malformed report ID (`not-a-valid-id`) as an invalid UUID (`chatgpt-3.png`).

## Reflection

- What I learned: I learned how least-privilege scopes (`sales` vs `sales:write`), HMAC-sealed confirmations, strict input validation, and an append-only `audit_log` work together as defense in depth.
- What was hard and how I got past it: Reusing Step 13's auth database meant Claude's cached OAuth client row only had `sales` and `offline_access`, so we had to add `sales:write` before connecting Step 16.
- What I will learn next on my own: I want to learn how the HMAC request-state codec binds company, user, tool, arguments, and expiry into a single-use confirmation token.



