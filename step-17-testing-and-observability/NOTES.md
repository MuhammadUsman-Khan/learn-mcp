Live MCP URL: https://learn-mcp-step-17.muhammadusman-khan.workers.dev/mcp

# Step 17 notes

Not deployed yet. See [ARCHITECTURE.md](ARCHITECTURE.md), [OBSERVABILITY.md](OBSERVABILITY.md) and [evals/](evals/).

## Architecture check: the deliberate driver import

With `import { Client } from "pg";` added to `src/summary.ts` (not committed), the check printed this and exited 1. The edit was then undone.

```text
FAIL R1 (only src/db.ts imports the database driver): src/summary.ts:4:import { Client } from "pg";
check-architecture: 1 violation(s). See ARCHITECTURE.md.
```

## Evals

The automated run (`npm run evals`) has not been run: it calls the paid Claude API. If it stays that way, the reason to record here is that I have no API credits, and the full manual pass of all 30 prompts in claude.ai and ChatGPT ([evals/manual.md](evals/manual.md)) replaces it.

## Setup by hand

1. Neon: create branch `step-17` from `step-16`. Put its connection strings in the git-ignored `.env.neon*` files, then `npm run db:migrate:all` (step 17 adds no migration).
2. Hyperdrive: `npm run db:app-password`, `npm run db:hyperdrive` (creates `learn-mcp-step-17-shared` and `-ent1`, query caching off), and put the ids in `wrangler.jsonc`.
3. `npx wrangler d1 create learn-mcp-step-17-auth`, put the id in `wrangler.jsonc`, then `npm run db:migrate`.
4. `npx wrangler kv namespace create learn-mcp-step-17-settings`, put the id in `wrangler.jsonc`.
5. `npx wrangler queues create` for `learn-mcp-step-17-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq`.
6. `npx wrangler secret put BETTER_AUTH_SECRET` and `npx wrangler secret put CONFIRMATION_KEY` (two different random values).
7. `npm run deploy`. A `.dev.vars` with fresh random values was made for local work.

## Reflection



