# Step 21 build checkpoint (Stockroom Inventory)

Paused on request. Nothing committed, pushed, deployed; no cloud, Stripe or secrets touched. No Docker or server was started. `npx tsc` and `npx tsc -p widgets` pass. **No test has been run yet.**

## DONE
- Copied step 20 source/config (no README/NOTES/secrets/node_modules), `npm install` done. Worker `learn-mcp-step-21`, placeholder ids in `wrangler.jsonc`, `BETTER_AUTH_URL` set, compat date 2026-12-09. Queues, workflows, AI, cron, enterprise Hyperdrive, events, search, skills removed.
- Chosen design: Core + Extras **Durable Objects PO drafts** (`src/drafts.ts`, `src/user-state.ts`) and **self-serve billing** (`src/billing/*`, `db/migrations/003_billing.sql`). Left out (to justify in NOTES.md): resources/prompts, SSO, enterprise tier, pgvector, KV catalog cache (KV only caches settings), skills, queues, workflows, tasks, events, directory listing. Roles: manager = admin/owner, staff = member.
- DB: `db/migrations/001_inventory.sql` (3NF, composite org_id FKs, RLS forced, ledger-based stock), `002_settings_and_audit.sql`, `003_billing.sql`; `db/seed-data.ts` (hardware/grocery datasets, one injection-style supplier note), `scripts/seed-company.ts`, `db/databases.ts` (single DB).
- Server: `src/inventory.ts` (SQL and rules), `src/tools.ts` (list_stock, get_product, list_suppliers, suggest_reorders, open_reorder_form, list/get/create/approve/cancel purchase order, receive_delivery, record_stock_movement, show_inventory_dashboard), `src/shapes.ts`, `src/run.ts`, `src/widgets.ts`, tenant module simplified, `src/index.ts`, settings (`approvalLimit`), audit tool list updated.
- Widgets (React): stock-table, reorder-form, po-card, dashboard, my-plan; `scripts/build-widgets.ts` updated (not yet run).
- Tests written, NOT run: `test/inventory.test.ts`, `test/tenancy/isolation.test.ts`, `test/billing.test.ts` (adapted), auth/cimd/membership/helpers (copied), test infra (single-DB `postgres.ts`, `global-setup.ts`, `database.ts`, `helpers.ts`, `vitest.config.ts`).

## NOT STARTED
- `test/security.test.ts` (injection quoting, confirmation binding, rate limit, tool annotations), `test/drafts.test.ts`, `test/widgets.test.ts` (render views, resources/read).
- `ARCHITECTURE.md`, `scripts/check-architecture.sh` adjustments (copied from step 20, text mentions old files), `SECURITY.md`, `RELEASE.md`, `OBSERVABILITY.md`, `TENANCY.md`, `CLIENT.md`, `NOTES.md` (first line `Live MCP URL: https://learn-mcp-step-21.muhammadusman-khan.workers.dev/mcp`, required-reading placeholder, `## Reflection` + 3 blank lines), `DISTRIBUTION.md` not needed (extra not chosen).
- `evals/run.ts` + 25-prompt eval set with RESULT placeholders, `scripts/staging-isolation.ts` rewrite (still uses list_orders), CI workflow (`.github/workflows`, outside folder), `.gitignore` check, comment cleanups (`scripts/app-password.ts`, `hyperdrive.ts` mention ENT1; `test/postgres.ts` pgvector wording; migration 002 comment on approval_limit).

## NEXT 5 STEPS
1. Start Docker Desktop; `npm run build:widgets`; `npm test` (fix failures; Docker stop afterwards only if no other containers run).
2. Write security, drafts and widgets tests; run `npm run test:queries` (RLS bypass mode).
3. Update `scripts/check-architecture.sh`, run `npm run check:architecture`; write ARCHITECTURE.md and SECURITY.md (threat model, one test per risk).
4. Write evals (25 prompts), staging-isolation script, RELEASE.md, CI workflow.
5. Write NOTES.md (design, extras justified, cloud setup commands, demo script, price, placeholders), CLIENT.md (placeholders), test-prompt and screenshot list.

## Commands
`cd step-21-capstone-mcp-app; npm run typecheck; npm test; npm run test:queries; npm run check:architecture`. Tests need Docker (Postgres container) or `TEST_PG_URL` pointing at a local throwaway server. `test/postgres.ts` pulls `pgvector/pgvector:pg18`; plain Postgres would do.

## Unverified
Everything at runtime: SQL (parameter typing in `inventory.ts`), tests, widget build and bundle size, DO draft flow, billing against fake Stripe, expected numbers in `inventory.test.ts`. Not verified in any client (Claude, ChatGPT). Cloud setup (D1, Neon project, Hyperdrive, KV, secrets, Stripe) not done: all ids are placeholders.
