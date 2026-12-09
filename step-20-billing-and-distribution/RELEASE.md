# Release and rollback runbook

| | Dev | Staging | Production |
| - | - | - | - |
| Worker | `wrangler dev` | `learn-mcp-step-20-staging` | `learn-mcp-step-20` |
| Config | top level + `.dev.vars` | `env.staging` | top level |
| Neon branches | dev | `step-20-staging` | `step-20` |
| Data | test | demo only, never copied from production | customers |
| Cron | none | none | every 5 minutes |

In `wrangler` commands, `--env staging` means staging and `--env=""` means production.

## First-time setup (once, by hand)

**Count first.** The free plan allows 10 Hyperdrive configs, 10 D1 databases and 5 cron triggers per account. Both environments need 4 Hyperdrive configs, 2 D1 databases and 1 cron trigger. Check with `npx wrangler hyperdrive list` and `npx wrangler d1 list`, and the cron triggers in the dashboard. If there is no room, see [costs and cleanup](../docs/costs-and-cleanup.md). Do not point staging at a production resource to save one.

Do each item for staging, then for production. Production is in brackets.

1. Neon: a branch `step-20-staging` (`step-20`, from `step-19`) for each database. A branch copies its parent's data, so make staging from demo data only. Put the owner's direct connection strings in `.env.neon.staging` and `.env.neon.ent1.staging` (`.env.neon`, `.env.neon.ent1`).
2. `npm run db:migrate:all -- --staging` (no flag).
3. `npm run db:app-password -- --staging`, then `npm run db:hyperdrive -- --staging` (no flag). Put the ids in `wrangler.jsonc`.
4. `npx wrangler d1 create learn-mcp-step-20-staging-auth` (`learn-mcp-step-20-auth`), put the id in `wrangler.jsonc`, then `npm run db:migrate:staging` (`npm run db:migrate`).
5. `npx wrangler kv namespace create learn-mcp-step-20-staging-settings` (`learn-mcp-step-20-settings`), put the id in `wrangler.jsonc`.
6. `npx wrangler queues create` for `learn-mcp-step-20-staging-order-imports`, `-order-imports-dlq`, `-events` and `-events-dlq` (the same four without `-staging`).
7. `npm run deploy:staging` (`npm run deploy:production`).
8. `npx wrangler secret put BETTER_AUTH_SECRET --env staging` and `CONFIRMATION_KEY` the same way (`--env=""`). Four different random values: never reuse one across environments.
9. Staging only: create two companies, load demo data (`npm run db:neon:seed`, `npm run embed`, each with `--file .env.neon.staging`), and give each company one customer the other does not have.
10. Stripe, test mode only: follow "Stripe setup" in NOTES.md (two prices, a webhook, and the secrets `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`). The staging price ids are `vars` under `env.staging`.

## CI settings (GitHub, in your fork)

- Environments `staging` and `production`. On `production`, add yourself under **Required reviewers** and limit it to `main`. That approval is the only thing that holds a release back after the checks.
- Secrets in both: `CLOUDFLARE_API_TOKEN` (scoped to Workers and D1 edit, not a global key) and `CLOUDFLARE_ACCOUNT_ID`.
- Secrets in `staging`: `ANTHROPIC_API_KEY` (a key for an eval workspace only), `EVAL_MCP_TOKEN` (company A) and `ISOLATION_TOKEN_B` (company B).
- Variables in `staging`: `ISOLATION_CUSTOMER_A`, `ISOLATION_CUSTOMER_B`.
- Repository variable `STEP20_DEPLOY` = `true`, last, when all of the above exists.

The two tokens come from the MCP Inspector's OAuth flow against staging and expire. When `verify-staging` fails on a token, replace the secret and re-run the failed job. The evals call the paid Claude API. Without API credits the job fails and CI cannot reach production: run the manual pass in [evals/manual.md](evals/manual.md) on staging, record it, and deploy production by hand.

## Release checklist

Before the merge:

- [ ] Version bumped in `package.json` and `src/index.ts`, and an entry in [CHANGELOG.md](CHANGELOG.md)
- [ ] No breaking change to a tool's name, arguments or result. If one is needed, keep the old form for a release and announce it
- [ ] The previous version could still run against the new data: database changes only add, queue messages and Workflow steps stay readable. Otherwise a rollback is not safe
- [ ] Neon migrations, if any, applied to staging (`npm run db:migrate:all -- --staging`). CI applies D1 migrations, not Neon's
- [ ] `npm run typecheck`, `npm test` and `npm run check:architecture` pass

After the merge, before approving production:

- [ ] `verify-staging` passed (isolation check and evals)
- [ ] The parts of [CROSS-CLIENT-TESTS.md](CROSS-CLIENT-TESTS.md) that the change touches pass against staging, all of it for a first or major release
- [ ] Neon migrations applied to production (`npm run db:migrate:all`)
- [ ] Note the current production version id: `npx wrangler deployments list --env=""`

After the release:

- [ ] Connect in claude.ai and ChatGPT and run one read-only prompt in each
- [ ] Watch for an hour (below)
- [ ] Tag the release

Once there is a first real eval run, put its pass rate (passed / total) in `evals/tools-baseline.json`. Until then the gate requires every prompt to pass.

## Gradual rollout (by hand)

CI deploys to everyone at once. For a risky change, leave the CI approval unapproved and instead, from the same commit:

```bash
npm run build:widgets
npx wrangler versions upload --env="" --message "<commit>"
npx wrangler versions deploy --env=""     # choose old 90%, new 10%
npx wrangler versions deploy --env=""     # later: new 100%
npx wrangler triggers deploy --env=""     # only if routes, crons or queue consumers changed
```

Limits: a Durable Object migration cannot go out this way (use `deploy`), each Durable Object runs one of the two versions, and a widget or tool list can differ between two requests while both versions serve.

## Rollback

Roll back first, fix through the pipeline afterwards.

```bash
npx wrangler deployments list --env=""
npx wrangler rollback <version-id> --env="" --message "why"
```

Then check `/mcp` with one read-only prompt, revert the commit on `main` (or the next push releases the fault again) and write down what happened.

A rollback changes the Worker's code and configuration only. It does **not** undo:

- D1 or Neon migrations, or rows already written
- KV entries, Durable Object storage, queued messages or Workflow runs
- routes, cron triggers or queue consumer settings (redeploy these from the older commit)

It cannot cross a Durable Object migration. If a secret was changed since that version, check which value is now in use.

Practise on staging (`--env staging`) before you need it: deploy twice with a visible difference, roll back, confirm the old behaviour.

## What to watch

In the dashboard, as in [OBSERVABILITY.md](OBSERVABILITY.md). Compare with the hour before the release.

| Watch | Roll back when |
| - | - |
| Worker errors and CPU time | errors appear that were not there before, or requests exceed the CPU limit |
| Logs: `event = tool_call`, `outcome = error` | a tool starts failing, or `database_unavailable` repeats |
| Logs: invocation status 401 and 403 | signed-in users are being refused |
| Traces: `db.transaction` and `tool <name>` durations | clearly and persistently slower |
| Queues, including both dead-letter queues | messages pile up or reach a dead-letter queue |
| Workflows | new runs error or stall |

Any sign of one company seeing another's data: roll back at once.

## Custom domain

Uncomment `routes` in `wrangler.jsonc`, set `BETTER_AUTH_URL` to the same origin, deploy. The token audience is that URL, so every client connects again, and the URL in NOTES.md changes. Do it before customers connect.
