Live MCP URL: https://learn-mcp-step-17.muhammadusman-khan.workers.dev/mcp

# Step 17 notes

See [ARCHITECTURE.md](ARCHITECTURE.md), [OBSERVABILITY.md](OBSERVABILITY.md) and [evals/](evals/).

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

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and 10 D1 databases, and all 10 of each were already in use after step 13. As in steps 14 to 16, both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) with no new database migration needed, and `DB` reuses step 13's auth D1 database (`learn-mcp-step-13-auth`, identical `0001_auth.sql` schema) with the shared `BETTER_AUTH_SECRET` while keeping distinct `iss`/`aud` claims per step URL and a distinct random `CONFIRMATION_KEY` secret for step 17. Observability (`logs` and `traces` at `head_sampling_rate: 1`), the settings KV namespace (`learn-mcp-step-17-settings`), all four queues (`learn-mcp-step-17-order-imports`, `-dlq`, `learn-mcp-step-17-events`, `-dlq`), the cron trigger (`*/5 * * * *`), and the Workflow (`learn-mcp-step-17-sales-report`) are this step's own.

## Client support and verification, checked 10 December 2026

- **CI (GitHub Actions):** Passed (`step-17` run `48387894428` on commit `a32bf63`: `completed / success`), running tests, cross-tenant suite, and `check:architecture`.
- **Claude (web): works.** Ran `get_sales_summary` (`claude.png`), November 2026 revenue (`PKR 464,310` from `11` orders, `claude-2.png`), and `search_sales_policy` (`claude-3.png`, correctly declining to guess with no policy documents loaded for this org). Captured a full Cloudflare Workers Trace (`trace.png`, trace `e5485dbdb52941488487d3ad1b8151d1`) showing D1 membership check, `db.transaction`, `tool search_sales_policy`, and Durable Object `takeRead` spans.
- **ChatGPT (custom MCP server): works (verified 10 December 2026).** Connected via OAuth, rendered the `Revenue by month (PKR)` MCP App widget (`5,494,140 PKR` from `135` orders, `1,798` units — `chatgpt.png`), and reported November 2026 revenue (`PKR 464,310` from `11` orders, `147` units — `chatgpt-2.png`). The paid Claude API eval script (`npm run evals`) has not been run (no API credits).

## Reflection

- What I learned: I learned how Workers Observability traces show every span of a tool call—D1 membership lookup, Durable Object rate-limit RPC, and Neon transactions—and how CI enforces architecture rules on every push.
- What was hard and how I got past it: Hitting a brief DNS/502 error during deploy required diagnosing it as a transient Cloudflare API hiccup before retrying, and testing `search_sales_policy` showed how the tool refuses to guess when no policy documents are loaded.
- What I will learn next on my own: I want to learn how to use trace spans to spot slow database or Durable Object calls before users notice them.



