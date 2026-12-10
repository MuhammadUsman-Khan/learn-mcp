# Release and rollback runbook (Stockroom Inventory)

| | Dev | Staging | Production |
| - | - | - | - |
| Worker | `wrangler dev` | `learn-mcp-step-21-staging` | `learn-mcp-step-21` |
| Config | top level + `.dev.vars` | `env.staging` | top level |
| Neon database / branch | local Docker Postgres or dev branch | `step-21-staging` | `step-21` |
| Data | test fixtures | demo companies only (`hardware`, `grocery`) | customers |
| Cron / Queues / Workflows | none | none | none |

In `wrangler` commands, `--env staging` targets staging and `--env=""` targets production.

## First-time setup (once, by hand)

**Check Cloudflare free-plan quotas first.** The free plan allows 10 Hyperdrive configs and 10 D1 databases per account. Each Stockroom Inventory environment needs 1 Hyperdrive config, 1 D1 database and 1 KV namespace (no queues, no workflows, no crons, no Workers AI). Check with `npx wrangler hyperdrive list` and `npx wrangler d1 list`. Because Stockroom Inventory has its own Postgres schema (`suppliers`, `products`, `purchase_orders`, `stock_movements`, plus `plans`), give it its own Neon database or project rather than sharing the sales schema from Steps 05–20.

Run each step for staging first, then production (shown in parentheses):

1. **Neon:** Create a dedicated Neon database or branch `step-21-staging` (`step-21`). Save the owner's direct connection string in git-ignored `.env.neon.staging` (`.env.neon`).
2. **Postgres migrations:** `npm run db:migrate:all -- --staging` (`npm run db:migrate:all`).
3. **App role & Hyperdrive:** `npm run db:app-password -- --staging`, then `npm run db:hyperdrive -- --staging` (omit `-- --staging` for prod). Copy the Hyperdrive ID into `wrangler.jsonc`.
4. **D1 auth DB:** `npx wrangler d1 create learn-mcp-step-21-staging-auth` (`learn-mcp-step-21-auth`), put the ID in `wrangler.jsonc`, then run `npm run db:migrate:staging` (`npm run db:migrate`).
5. **KV settings cache:** `npx wrangler kv namespace create learn-mcp-step-21-staging-settings` (`learn-mcp-step-21-settings`), put the ID in `wrangler.jsonc`.
6. **Deploy Worker:** `npm run deploy:staging` (`npm run deploy:production`).
7. **Secrets (distinct per environment):**
   - `npx wrangler secret put BETTER_AUTH_SECRET --env staging` (`--env=""`)
   - `npx wrangler secret put CONFIRMATION_KEY --env staging` (`--env=""`)
   - `npx wrangler secret put STRIPE_SECRET_KEY --env staging` (`--env=""`) — Stripe test-mode secret key
   - `npx wrangler secret put STRIPE_WEBHOOK_SECRET --env staging` (`--env=""`) — Stripe test-mode webhook secret for `/stripe/webhook`
8. **Stripe Price IDs:** Set `STRIPE_PRICE_PRO` and `STRIPE_PRICE_TEAM` in `wrangler.jsonc` under `env.staging.vars` and top-level `vars`.
9. **Staging demo companies:** Create two companies on `/company`, seed one with `hardware` and one with `grocery` (`npm run db:neon:seed -- hardware <orgA> --file .env.neon.staging` and `grocery <orgB>`).

## CI settings (GitHub, in your fork)

The workflow lives in `.github/workflows/step-21.yml`.

- Every push and PR runs `bash scripts/check-architecture.sh`, `npm ci`, `npm run typecheck`, and `npm test` (both normal RLS mode and `test:queries` bypass mode against a fresh Postgres 18 service container).
- Create GitHub Environments `staging` and `production` (with **Required reviewers** on `production`, restricted to `main`).
- Secrets in both environments: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
- Secrets in `staging`: `ANTHROPIC_API_KEY`, `EVAL_MCP_TOKEN` (Company A token), `ISOLATION_TOKEN_B` (Company B token).
- Variables in `staging`: `ISOLATION_SKU_A` (e.g. `HW-001`), `ISOLATION_SKU_B` (e.g. `GR-101`).
- Repository variable `STEP21_DEPLOY` = `true` once all staging and production resources exist.

## Release checklist

Before merging to `main`:

- [ ] No breaking change to a tool name, argument schema or `structuredContent` shape
- [ ] All SQL migrations are additive so the previous Worker version can still run during rollback
- [ ] Neon migrations applied to staging (`npm run db:migrate:all -- --staging`)
- [ ] `npm run typecheck`, `npm test` (normal + bypass), and `npm run check:architecture` pass

After merging, before approving `production`:

- [ ] `verify-staging` passed (`scripts/staging-isolation.ts` + `evals/run.ts`) or manual pass in `evals/manual.md` recorded
- [ ] Neon migrations applied to production (`npm run db:migrate:all`)
- [ ] Record current production version ID: `npx wrangler deployments list --env=""`

After approving production:

- [ ] Smoke-test `/mcp` in Claude and ChatGPT with read-only prompts (`list_stock`, `show_inventory_dashboard`, `get_my_plan`)
- [ ] Monitor Cloudflare Workers Logs & Traces for 1 hour (see `OBSERVABILITY.md`)
- [ ] Tag the release

## Gradual rollout (by hand)

For a risky change, upload a version and split traffic before full promotion:

```bash
npm run build:widgets
npx wrangler versions upload --env="" --message "<commit>"
npx wrangler versions deploy --env=""   # 90% old / 10% new, then 100% new
```

Note: Durable Object schema migrations cannot use gradual traffic splitting; deploy those directly with `npm run deploy:production`.

## Rollback

Roll back immediately before investigating:

```bash
npx wrangler deployments list --env=""
npx wrangler rollback <version-id> --env="" --message "reason"
```

Verify `/mcp` with a read-only call, then revert the faulty commit on `main`. Rollback reverts Worker code and config only; it does not undo SQL migrations, already-written Postgres rows, KV entries, or Durable Object state.

## What to watch

| Signal | Roll back when |
| - | - |
| Worker errors / CPU time | New unhandled exceptions or CPU limit errors appear |
| Logs: `event = tool_call`, `outcome = error` | Tools start returning `database_unavailable` or throwing |
| Invocation status 401 / 403 | Valid signed-in users are refused |
| Traces: `db.transaction` / `tool <name>` | Latency rises persistently |
| `stripe_webhook` outcome `error` | Valid signed Stripe events fail to apply |
| Any cross-tenant data leak | Roll back immediately |
