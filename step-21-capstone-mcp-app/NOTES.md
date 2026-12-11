Live MCP URL: https://learn-mcp-step-21.muhammadusman-khan.workers.dev/mcp

> **Deployment status:** Live at `https://learn-mcp-step-21.muhammadusman-khan.workers.dev/mcp` (Worker `learn-mcp-step-21`, Neon `inventory` schema, KV `7cd40100130d4f4eb54e5096330533a6`, shared D1 `learn-mcp-step-13-auth`, Stripe test-mode webhook `we_1Ul1J2FIGbhH8ZufD3qviEZa`). Two sample companies are seeded (`Stockroom Karachi` with `hardware` and `Personal` with `grocery`). Verified live in **claude.ai** (`claude.png`–`claude-5.png`) and **ChatGPT** (`chatgpt.png`–`chatgpt-5.png`) across **all 5 MCP App screens** (`dashboard`, `stock-table`, `reorder-form`, `my-plan`, `po-card`), including cross-client Durable Object draft handoff (draft created in Claude submitted in ChatGPT as `PO-1001`, $270.00 USD).
>
> **Demo video (up to 3 minutes):** https://youtu.be/93OOnqBtci4
> **Project defence video (up to 10 minutes):** https://youtu.be/MoxgFhfVUWo

# Step 21: Capstone — Stockroom Inventory

**Stockroom Inventory** is a fresh multi-tenant remote MCP App built from Stockroom's brief (not an extension of the sales server). Small distributors and retailers run daily stock checks, reorders, purchase-order approvals, deliveries, and stock adjustments directly inside Claude and ChatGPT, with interactive screens chosen from user intent.

## Architecture

```mermaid
flowchart LR
  subgraph Clients["AI Clients (Claude / ChatGPT)"]
    Chat["Chat + 5 Sandboxed MCP App Widgets"]
  end

  subgraph Edge["Cloudflare Worker: learn-mcp-step-21"]
    Gate["/mcp OAuth 2.1 Gate<br/>requireMcpAuth + resolveTenant"]
    Harden["Tool Wrapper (src/audit.ts)<br/>scopes, read limit, billing meter, audit, untrusted note"]
    Tools["25 MCP Tools + 5 HTML Resources"]
    Webhook["POST /stripe/webhook<br/>HMAC-verified, idempotent"]
    Pages["/company & /billing/* Pages"]
  end

  subgraph TenantStores["Tenant-Scoped Stores"]
    D1["Cloudflare D1<br/>Better Auth users, orgs, roles, OAuth tokens"]
    KV["Workers KV (CONFIG)<br/>org:&lt;orgId&gt;:settings (5m TTL)"]
    UserDO["UserState DO (SQLite)<br/>org:&lt;orgId&gt;:user:&lt;userId&gt;<br/>PO draft, rate limits, confirm nonces"]
    UsageDO["CompanyUsage DO (SQLite)<br/>org:&lt;orgId&gt;<br/>Monthly metered units"]
    Neon["Neon Postgres (via Hyperdrive)<br/>stockroom_app role + FORCE RLS<br/>3NF inventory, settings, audit_log, billing"]
  end

  Stripe["Stripe Checkout & Webhooks (Test Mode)"]

  Chat -- "Bearer JWT (stock / stock:write)" --> Gate
  Gate --> D1
  Gate --> Harden
  Harden --> Tools
  Tools --> Neon
  Tools --> KV
  Tools --> UserDO
  Tools --> UsageDO
  Tools -- "Checkout URL (outside chat)" --> Stripe
  Stripe -- "Signed webhook" --> Webhook
  Webhook --> Neon
  Pages --> D1
```

**Tenant boundary:** Every request resolves `(userId, orgId, role)` fresh from the verified JWT + D1 `member` table. No tool accepts a company or user ID (`scripts/check-architecture.sh` R7). Postgres queries run through `forTenant()` with `SET LOCAL search_path = inventory` and `set_config('app.tenant_id', orgId, true)` under forced RLS (`stockroom_app` has `NOBYPASSRLS`) — isolating Stockroom Inventory cleanly from Steps 05–20 (`public` schema) while sharing the free-plan Hyperdrive config; KV keys and Durable Object names are constructed exclusively in `src/tenant/` under `org:<orgId>`.

**Graceful fallbacks:**
- **Clients without MCP App widgets:** Every screen-linked tool (`list_stock`, `open_reorder_form`, `get_purchase_order`, `show_inventory_dashboard`, `get_my_plan`) returns complete plain text + `structuredContent`. `suggest_reorders` + `create_purchase_order` cover reordering without `reorder-form`.
- **Clients without form/URL elicitation:** Destructive tools fall back to an HMAC-sealed, single-use `confirmation_token` two-call flow; `upgrade_plan` returns the Stripe Checkout URL in plain text.
- **KV cache unavailable:** `readSettings()` falls back transparently to Neon Postgres.

## Core requirements coverage

| Core row | Implementation | Proof |
| - | - | - |
| Remote server & well-designed tools | 25 tools (`src/tools.ts`, `src/drafts.ts`, `src/billing/tools.ts`, `src/company.ts`) with annotations, Zod bounds, recoverable errors | `test/inventory.test.ts`, `test/security.test.ts` |
| Sign-in, many companies & roles | Better Auth + organization plugin on D1; `manager` (`owner`/`admin`) vs `staff` (`member`) with configurable `approval_limit` | `test/auth.test.ts`, `test/cimd.test.ts`, `test/tenancy/membership.test.ts` |
| Tenant isolation everywhere | Forced RLS, composite `(org_id, ...)` FKs, `org:<orgId>` KV/DO keys, cross-tenant suite + RLS bypass mode | `test/tenancy/isolation.test.ts`, `test/tenancy/helpers.test.ts`, `npm run test:queries` |
| 3NF business data in Neon | `db/migrations/001_inventory.sql` (`suppliers`, `products`, `supplier_products`, `purchase_orders`, `purchase_order_lines`, ledger `stock_movements`) | `test/inventory.test.ts` (including concurrent sales lock) |
| Screens chosen from intent | 5 single-file React widgets (`stock-table`, `reorder-form`, `po-card`, `dashboard`, `my-plan`) built to ~451 KB each | `test/widgets.test.ts`, `scripts/build-widgets.ts` |
| Security hardening | `SECURITY.md` threat model, `stock`/`stock:write` scopes, HMAC confirmations, prompt-injection quoting + `UNTRUSTED_NOTE`, append-only `audit_log` | `test/security.test.ts`, `scripts/check-architecture.sh` |
| Proven & observable | 101 automated tests (normal + bypass), 25-prompt eval suite (`evals/`), structured `tool_call`/`stripe_webhook` logs, traces (`OBSERVABILITY.md`) | `npm test`, `evals/prompts.json`, `evals/manual.md` |
| Production CI/CD & runbook | `env.staging` + top-level prod in `wrangler.jsonc`, `.github/workflows/step-21.yml`, `scripts/staging-isolation.ts`, `RELEASE.md` | `.github/workflows/step-21.yml`, `RELEASE.md` |
| Pricing | Monthly plans + Cloudflare/Neon unit economics in `CLIENT.md` and below | `CLIENT.md`, `db/migrations/003_billing.sql` |

## Extras chosen (2) — justified

### 1. Consistent per-user state — Durable Objects (`UserState`)
- **Client need:** Warehouse staff walk the aisles and add items to a supplier purchase order across several messages ("add 50 boxes of wood screws… also add 20 boxes of hex bolts… change wood screws to 80… submit"). They also need strict per-user write/read rate limits and single-use confirmation nonces.
- **Why simpler isn't enough:** Worker memory disappears between requests across isolates; Workers KV is eventually consistent and can drop rapid line edits or allow double-submissions on retries; writing unfinished drafts into Neon mixes half-built scratchpads with business records and still requires cleanup.
- **Running cost:** SQLite-backed Durable Objects work on Cloudflare's free tier (100k requests/day) and on Workers Paid (\$5/mo includes 1M requests/mo; marginal cost < \$0.05/company/month). Abandoned drafts auto-expire via a 24-hour DO alarm so storage stays near zero.
- **Fallback:** Staff who already know every line can skip drafts and call `create_purchase_order` directly (or click in `open_reorder_form`), with `request_key` idempotency.

### 2. Self-serve plans and billing — `CompanyUsage` DO + Stripe Checkout & Webhooks
- **Client need:** Stockroom sells Stockroom Inventory as a multi-tenant SaaS to many small distributors (Free / Pro \$29 / Team \$99), so each company needs atomic monthly usage metering and a self-serve upgrade path without manual invoicing.
- **Why simpler isn't enough:** Counting calls in KV loses increments under concurrency; trusting a client flag or tool argument for plan upgrades is spoofable. An atomic `CompanyUsage` DO prevents concurrent calls from exceeding the plan limit, and signed Stripe webhooks writing to `company_plans` make Stripe the single source of truth.
- **Running cost:** Included in Workers Paid (\$5/mo) + Neon shared DB + Stripe standard fee (2.9% + \$0.30 per paid transaction).
- **Fallback:** Works with or without URL-mode elicitation (returns the Stripe Checkout link in text and inside `my-plan`). Setting `BILLING_LINKS="off"` keeps usage limits active while hiding external purchase links when required by a directory policy.

## Extras intentionally left out (1 line each)

- **Reference data and starter prompts (Resources & prompts):** All lookup workflows (`list_stock`, `get_product`, `list_suppliers`, `suggest_reorders`) are cleaner as parameterized tools, and several clients still have inconsistent resource-attachment menus.
- **Company sign-in (SSO):** Target small distributors (5–30 staff) do not run enterprise IdPs (Okta/Entra); email/password OAuth keeps onboarding simple and zero-cost.
- **Enterprise tier (dedicated Neon DB):** No enterprise customer requires physical DB separation yet; forced RLS + composite `org_id` FKs provide strong multi-tenant isolation while `src/tenant/database.ts` preserves a clean router seam for later.
- **Search by meaning (`pgvector`):** Stockroom Inventory queries structured SKUs, product names, and suppliers rather than long unstructured policy documents, so indexed SQL search avoids Workers AI latency and embedding costs.
- **Fast, slightly stale catalog cache (Workers KV):** Stock levels change on every sale or delivery and must stay strongly consistent in Neon; KV is used only for slow-changing `company_settings` (5-minute TTL).
- **Know-how (Skills over MCP):** Reorder calculations are deterministic SQL (`suggest_reorders` + `open_reorder_form`), so baking them into code is more reliable than teaching the model a multi-step prose skill.
- **Background work (Queues):** Daily inventory operations and small POs finish in well under a second; CSV bulk imports are out of scope for v1.
- **Multi-step job with waiting (Workflows):** PO approval is a synchronous state transition (`pending_approval` → `approved`) triggered when a manager calls `approve_purchase_order`, with no multi-day background sleep loop needed in v1.
- **Long-running work (Tasks):** No tool runs longer than a single request, so MCP Tasks would add protocol surface and client fallback complexity with no user benefit.
- **Outbound alerts (Events):** Small distributors check `show_inventory_dashboard` and `list_stock(status="attention")` in chat rather than running webhook receiver servers.
- **Directory listing (`DISTRIBUTION.md`):** Stockroom sells directly to existing distributor accounts first before submitting to public app directories.

## Automated verification & evaluation

### Local automated suite (verified)
- `npm run build:widgets` — all 5 widgets built (`stock-table`: 451 KB, `reorder-form`: 451 KB, `po-card`: 451 KB, `dashboard`: 451 KB, `my-plan`: 450 KB)
- `npm run typecheck` — `wrangler types && tsc && tsc -p widgets` passed (exit 0)
- `npm test` (normal forced-RLS mode) — **10 test files, 101 tests passed** (`auth`, `cimd`, `inventory`, `drafts`, `billing`, `security`, `widgets`, `tenancy/isolation`, `tenancy/membership`, `tenancy/helpers`)
- `npm run test:queries` (RLS bypass mode) — **10 test files, 101 tests passed** (proves explicit `org_id` query filtering holds even if RLS were disabled)
- `npm run check:architecture` — all boundaries R1–R9 hold (exit 0)

### 25-prompt evaluation
- Prompt set: [`evals/prompts.json`](evals/prompts.json) (25 staff & manager prompts across all core tools, PO drafts, billing, and all 5 widgets)
- Automated runner: `npm run evals` ([`evals/run.ts`](evals/run.ts))
- Manual cross-client sheet: [`evals/manual.md`](evals/manual.md) — verified live in both **claude.ai** (`claude.png`–`claude-5.png`) and **ChatGPT** (`chatgpt.png`–`chatgpt-5.png`) across all 5 widgets (`dashboard`, `stock-table`, `reorder-form`, `my-plan`, `po-card`) and both Extras (cross-client DO PO draft + live metered billing).

## Cloud setup for a new deployment / client

See [`RELEASE.md`](RELEASE.md) for the complete staging + production runbook. Summary for production:

```bash
# 1. Create a dedicated Neon database/branch and save its direct URL in git-ignored .env.neon
npm run db:migrate:all
npm run db:app-password
npm run db:hyperdrive

# 2. Create Cloudflare D1 and KV, put their IDs + Hyperdrive ID + Stripe Price IDs in wrangler.jsonc
npx wrangler d1 create learn-mcp-step-21-auth
npm run db:migrate
npx wrangler kv namespace create learn-mcp-step-21-settings

# 3. Deploy and set secrets
npm run deploy:production
npx wrangler secret put BETTER_AUTH_SECRET --env=""
npx wrangler secret put CONFIRMATION_KEY --env=""
npx wrangler secret put STRIPE_SECRET_KEY --env=""
npx wrangler secret put STRIPE_WEBHOOK_SECRET --env=""

# 4. Seed two sample companies (after creating them on /company)
npm run db:neon:seed -- hardware <orgIdA>
npm run db:neon:seed -- grocery <orgIdB>
```

## Known limits and fallbacks

- **Cloudflare free-plan quotas:** Free accounts cap at 10 Hyperdrive configs and 10 D1 databases (already occupied by Steps 04–13). To keep Steps 01–20 running untouched on the same account, Stockroom Inventory isolates all its Postgres tables and migration tracking into a dedicated `inventory` schema (`SET LOCAL search_path = inventory` per transaction in `src/db.ts`) over the shared Hyperdrive config (`949a6703f7344183ab46026a48336c75`) and reuses `learn-mcp-step-13-auth` D1 with `stock`/`stock:write` scopes enabled alongside `sales`/`sales:write`.
- **Operator email verification:** Invitations require the recipient's email to be verified in D1 manually (`TENANCY.md`) because no email sender is wired in v1.
- **Full-delivery receiving only:** `receive_delivery` marks an approved PO received in full; use `record_stock_movement` for partial deliveries.
- **Client extension support:** All screens degrade to full text + `structuredContent`, and all confirmations/payments degrade cleanly when elicitation is absent.

## Pricing summary

- **Free:** \$0/month — 1,000 units/month
- **Pro:** \$29/month — 20,000 units/month (target distributor; ~\$2.00–\$2.50/mo direct Cloudflare + Neon + Stripe cost → ~91% gross margin)
- **Team:** \$99/month — 100,000 units/month

Full breakdown is in [`CLIENT.md`](CLIENT.md).

## Three-minute demo script

1. **0:00–0:40 — Stock health from intent:** Ask *"Give me an overview of our stock health"* → `show_inventory_dashboard` renders the KPI dashboard (`dashboard` widget). Ask *"Show me what is low or out of stock"* → `list_stock` renders `stock-table`.
2. **0:40–1:25 — Interactive reorder & multi-turn draft:** Ask *"Open the reorder form so I can review quantities"* → `open_reorder_form` renders `reorder-form` grouped by supplier; place one PO from the widget. Then demonstrate the Durable Object extra: add two items across two messages (`add_to_po_draft`), inspect (`view_po_draft`), and submit (`submit_po_draft`).
3. **1:25–2:05 — Guardrails & approvals:** Show `get_purchase_order` (`po-card` widget), approve a PO as manager (`approve_purchase_order`), receive its delivery (`receive_delivery`), and trigger a destructive confirmation (`cancel_purchase_order` or negative stock write-off) showing the server refuses without confirmation.
4. **2:05–2:35 — Multi-tenancy & billing:** Show Company B (`grocery`) sees only `GR-*` items and zero `HW-*` items. Ask *"What plan are we on?"* → `get_my_plan` renders `my-plan` with usage bar and Stripe Checkout upgrade link outside the chat.
5. **2:35–3:00 — Close:** Recap 3NF ledger + forced RLS + 101 passing tests + \$29/mo Pro pricing.

## Videos

- **Demo video (up to 3 minutes):** https://youtu.be/93OOnqBtci4
- **Project defence video (up to 10 minutes):** https://youtu.be/MoxgFhfVUWo

## Required reading: Sell the work, not the software

After reading [Sell the work, not the software](https://agentfactory.panaversity.org/from-skills-to-income/sell-the-work-not-the-software/) and the three pages after it, the first service I would sell is a done-for-you **Weekly Stock & Reorder Pack** for small wholesale hardware and grocery distributors (5–25 staff) in Pakistan and the GCC who still track inventory in spreadsheets and WhatsApp. Using my Stockroom Inventory MCP app, I would audit their weekly stock movements, flag out-of-stock and low items, prepare ready-to-approve supplier purchase orders, and send a human-checked weekly stock health brief directly to the owner—priced at **$40 per completed weekly stock-and-reorder cycle** (or **$150/month for 4 weekly cycles**), so the owner pays for avoided stockouts and finished purchase orders rather than another software tool to learn.

## Reflection

- **What I learned:** I learned how to design a complete multi-tenant MCP app from a client brief by keeping only the core stack plus two justified extras (Durable Object drafts and Stripe billing) instead of adding unnecessary technologies.
- **What was hard and how I got past it:** Hitting Cloudflare's free-plan limits for Hyperdrive and D1 meant Step 21 couldn't get its own database connection without breaking earlier steps, so we isolated Step 21 into a dedicated `inventory` Postgres schema with transaction-local `search_path`, and we also cleared old ChatGPT plugins so all 5 widgets worked in both Claude and ChatGPT.
- **What I will learn next on my own:** I want to test Stockroom Inventory with a real local distributor to validate their actual reorder workflow and record real client acceptance tests.
