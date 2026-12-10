Live MCP URL: https://learn-mcp-step-18.muhammadusman-khan.workers.dev/mcp

# Step 18 notes

Staging (`https://learn-mcp-step-18-staging.muhammadusman-khan.workers.dev/mcp`) and production (`https://learn-mcp-step-18.muhammadusman-khan.workers.dev/mcp`) are deployed.

- [RELEASE.md](RELEASE.md): environments, first-time setup, CI settings, release checklist, gradual rollout, rollback.
- [CROSS-CLIENT-TESTS.md](CROSS-CLIENT-TESTS.md): the manual plan. Not run yet.
- [CHANGELOG.md](CHANGELOG.md), and the pipeline in `.github/workflows/step-18.yml` (never run).

Still to do: the setup in RELEASE.md, the first staging and production deploys, the evals (they call the paid Claude API), the cross-client tests and screenshots, a practice rollback, and the project defence video. There is no custom domain yet.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and 10 D1 databases, and all 10 of each were already in use after step 13. Both staging and production Workers have their own KV settings namespaces (`learn-mcp-step-18-staging-settings`, `learn-mcp-step-18-settings`), their own four queues each (8 total), their own Workflows (`learn-mcp-step-18-staging-sales-report`, `learn-mcp-step-18-sales-report`), and distinct random `CONFIRMATION_KEY` secrets. Because of the free-plan 10-D1 and 10-Hyperdrive caps, both environments reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) and step 13's auth D1 (`learn-mcp-step-13-auth`) with the shared `BETTER_AUTH_SECRET` while keeping distinct `iss`/`aud` claims per Worker URL. In a paid/production rollout beyond the free tier, staging would use separate Neon branches, Hyperdrive configs, and D1 auth database as documented in [RELEASE.md](RELEASE.md).

## Client support and verification, checked 10 December 2026

- **CI (GitHub Actions):** Passed (`step-18` run `48390405463` on commit `1d71854`: `completed / success`).
- **Claude (web) on production:** Works. Verified `list_my_companies` (`Stockroom Karachi` active, `claude.png`), `get_sales_summary` monthly chart (`5,494,140 PKR`, `claude-2.png`), `list_orders` November 2026 table (`11` orders, `claude-3.png`), and `list_recent_events` (`NEW-00001`, `NEW-00002`, threshold alert, `claude-4.png`). Both staging and production returned `401` unauthenticated on `/mcp` and `200` on `/company` and `/api/auth/jwks`.
- **ChatGPT (custom MCP server) on production: works (verified 10 December 2026).** Connected via OAuth to `Stockroom Karachi` (`chatgpt.png`), rendered the November 2026 `Orders` MCP App widget (`11` orders — `chatgpt-2.png`), and rendered the `Revenue by month (PKR)` MCP App widget (`5,494,140 PKR` from `135` orders — `chatgpt-3.png`).
- **Remaining:** Full `CROSS-CLIENT-TESTS.md` matrix, practice rollback log, and project defence video (tag `step-18-done` held until video link is added).

## Reflection

- What I learned: I learned how staging and production environments are separated with Wrangler environments (`--env staging` vs `--env=""`), distinct KV/queue/workflow resources, and a structured release and rollback runbook.
- What was hard and how I got past it: Free-plan limits meant staging and production had to share the auth D1 and Hyperdrive bindings while keeping separate KV, queues, workflows, and `CONFIRMATION_KEY` secrets, which we documented honestly in `NOTES.md`.
- What I will learn next on my own: I want to practice a real `wrangler rollback` and run the cross-client checklist across Claude Desktop and ChatGPT.



