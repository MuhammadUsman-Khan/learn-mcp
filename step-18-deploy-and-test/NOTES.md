Live MCP URL: https://learn-mcp-step-18.muhammadusman-khan.workers.dev/mcp

# Step 18 notes

Staging (`https://learn-mcp-step-18-staging.muhammadusman-khan.workers.dev/mcp`) and production (`https://learn-mcp-step-18.muhammadusman-khan.workers.dev/mcp`) are deployed.

- [RELEASE.md](RELEASE.md): environments, first-time setup, CI settings, release checklist, gradual rollout, rollback.
- [CROSS-CLIENT-TESTS.md](CROSS-CLIENT-TESTS.md): the manual plan. Not run yet.
- [CHANGELOG.md](CHANGELOG.md), and the pipeline in `.github/workflows/step-18.yml` (never run).

Still to do: the setup in RELEASE.md, the first staging and production deploys, the evals (they call the paid Claude API), the cross-client tests and screenshots, a practice rollback, and the project defence video. There is no custom domain yet.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and 10 D1 databases, and all 10 of each were already in use after step 13. Both staging and production Workers have their own KV settings namespaces (`learn-mcp-step-18-staging-settings`, `learn-mcp-step-18-settings`), their own four queues each (8 total), their own Workflows (`learn-mcp-step-18-staging-sales-report`, `learn-mcp-step-18-sales-report`), and distinct random `CONFIRMATION_KEY` secrets. Because of the free-plan 10-D1 and 10-Hyperdrive caps, both environments reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) and step 13's auth D1 (`learn-mcp-step-13-auth`) with the shared `BETTER_AUTH_SECRET` while keeping distinct `iss`/`aud` claims per Worker URL. In a paid/production rollout beyond the free tier, staging would use separate Neon branches, Hyperdrive configs, and D1 auth database as documented in [RELEASE.md](RELEASE.md).

## Reflection



