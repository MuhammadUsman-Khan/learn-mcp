# Security of Stockroom Inventory (Step 21)

## Threat model

**Assets.** Each company's products, stock ledger (`stock_movements`), suppliers, unit costs, purchase orders, company settings, billing plan and Stripe references; its member list and roles; Better Auth sign-in records and OAuth tokens; server secrets (`BETTER_AUTH_SECRET`, `CONFIRMATION_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `stockroom_app` DB password); and metered Neon/Cloudflare capacity.

**Attackers.** An unauthenticated caller on the internet; a signed-in user of another company; a staff member trying to use manager-only tools or bypass the PO approval limit; a removed or demoted user holding a previously issued token; an outsider who injects instructions into supplier notes, product names or PO notes; a malicious OAuth client or forged Stripe webhook sender.

**Entry points.** `/mcp` (25 MCP tools + 5 MCP App HTML resources), OAuth and Better Auth endpoints (`/api/auth/*`, allowlisted in `AUTH_ENDPOINTS`), `/company` and `/billing/*` web pages, `/stripe/webhook`, and Durable Objects (`UserState`, `CompanyUsage`).

## Risks, ranked, with fix and proof

| # | Risk | Fix | Test |
| - | - | - | - |
| 1 | Cross-tenant read or write (guessed PO numbers, SKUs, suppliers, or shared KV/DO keys) | No tool accepts a company or user ID; tenant comes from verified JWT + D1 membership lookup on every call; explicit `org_id` filters plus `FORCE ROW LEVEL SECURITY` and composite `(org_id, ...)` FKs; `org:<orgId>` keys for KV and DOs | `test/tenancy/isolation.test.ts`, `test/tenancy/helpers.test.ts`, `test/drafts.test.ts` ("keeps each person's and each company's draft apart"), `npm run test:queries` |
| 2 | Prompt injection in supplier notes, product names or PO notes tricks the model into approving or changing records | Stored text is wrapped with `asData(...)` and every reply carrying stored text appends `UNTRUSTED_NOTE`; all 5 React widgets escape text (no `dangerouslySetInnerHTML`); destructive/access tools require confirmation | `test/security.test.ts` ("text that outsiders wrote"), `test/widgets.test.ts` ("renders all 5 views and escapes hostile HTML...") |
| 3 | Forged, tampered, replayed, expired or cross-user confirmation | HMAC-SHA256 sealed state (`src/confirm.ts`) bound to `[orgId, userId, tool, args]`, 5-minute TTL, single-use nonce recorded in `UserState` DO | `test/security.test.ts` ("confirmation by elicitation", "two-call fallback") |
| 4 | Forged, wrong-audience, wrong-issuer or expired bearer token accepted | `requireMcpAuth` checks JWKS signature, issuer, audience (`<BETTER_AUTH_URL>/mcp`), expiry and `stock` scope | `test/auth.test.ts`, `test/security.test.ts` ("scopes and tokens") |
| 5 | Removed or demoted member keeps acting with an existing token | `resolveTenant` reads `member` role from D1 on every request; `remove_member` deletes membership and revokes OAuth tokens/consents immediately | `test/tenancy/membership.test.ts`, `test/inventory.test.ts` |
| 6 | Read-only token calls a write tool, or staff bypasses manager/approval-limit rules | `harden()` attaches `requireScopes("stock", "stock:write")` to every non-read-only tool (HTTP 403 `insufficient_scope`); `isManager()` and `company_settings.approval_limit` enforced inside tool handlers and SQL | `test/security.test.ts` ("scopes and tokens"), `test/inventory.test.ts`, `test/billing.test.ts` |
| 7 | Oversized, malformed or negative/zero inventory quantities or concurrent stock oversell | Strict Zod bounds on every input; SQL `CHECK` constraints; `SELECT ... FOR UPDATE` row locking in `recordMovement` and `setStatus` | `test/security.test.ts` ("input limits and tool annotations"), `test/inventory.test.ts` ("keeps stock above zero under concurrent sales") |
| 8 | Forged, replayed, stale or cross-tenant Stripe webhook changes a company's plan | HMAC-SHA256 `stripe-signature` verification with timestamp tolerance, test-mode-only guard, `stripe_refs` ownership lookup via RLS `webhook_lookup` policy, `stripe_events` idempotency table, `changed_at` ordering guard | `test/billing.test.ts` ("the webhook") |
| 9 | Cost abuse or runaway retries | Per-user Durable Object limits (20 writes/min, 300 reads/min); per-company monthly unit quota in `CompanyUsage` DO; Better Auth sign-in rate limit; idempotent `source_key` on POs | `test/drafts.test.ts` ("limits writes to 20 a minute per person"), `test/security.test.ts` ("limits, secrets and the audit log"), `test/billing.test.ts` ("limits") |
| 10 | Secrets or personal data leaked in logs/replies, or tampered audit trail | Structured logs emit IDs/codes only; `audit_log` stores `org_id`, `user_id`, `request_id`, `tool`, `outcome`, `duration_ms` (never arguments or results) and revokes `UPDATE`/`DELETE`/`TRUNCATE` from `stockroom_app` | `test/security.test.ts` ("limits, secrets and the audit log") |

## Scopes: what `requireScopes` checks and what it does not

`requireScopes("stock", "stock:write")` (from `@modelcontextprotocol/server`, wired automatically in `src/audit.ts` for every tool where `readOnlyHint !== true`) verifies the scopes inside the JWT before the tool handler runs and challenges with HTTP 403 `insufficient_scope` if missing. It does not check company membership, manager role (`admin`/`owner`), or `approval_limit`; those are checked inside `resolveTenant`, `src/tools.ts`, `src/company.ts`, `src/billing/tools.ts`, and `src/inventory.ts`.

## Confirmations

Confirmed tools (6):
- `cancel_purchase_order` (managers only; word `CANCEL`)
- `record_stock_movement` when `reason === "adjustment"` and `delta < 0` (write-offs; word `WRITEOFF`)
- `clear_po_draft` when a draft exists (word `CLEAR`, bound to `draft.id`)
- `update_company_settings` (managers only; word `CHANGE`)
- `invite_member` (managers only; word = email)
- `remove_member` (managers only; word = email)

When the client supports form elicitation, the server asks directly via `input_required`; otherwise it falls back to the two-call HMAC `confirmation_token`.

## No token passthrough

The `/mcp` gate sets `authInfo.token = ""`. Downstream calls to Neon (via Hyperdrive), D1, KV, Durable Objects, and Stripe never carry the user's OAuth token.

## Accepted risks

- **Two-call fallback without elicitation.** If a client lacks form elicitation, the model relays `confirmation_token`; the client's own tool-approval prompt is the user-visible guard. Keep write tools on "ask every time".
- **Additive writes are unconfirmed.** `create_purchase_order`, `add_to_po_draft`, `submit_po_draft`, `receive_delivery`, and sales/return movements are not confirmed by elicitation; they are scope-gated (`stock:write`), rate-limited, idempotent where needed, and audited. Purchase orders still require manager approval (or stay within `approval_limit`).
- **Tools only in `audit_log`.** Resource reads, failed OAuth/scope checks, and web page actions are not written to `audit_log` (they appear in Cloudflare invocation logs).
- **Operator email verification.** Because no email service is wired, password sign-ups are verified manually in D1 before accepting invitations. Real client onboarding should add transactional email verification or SSO.
- **No Origin allowlist on `/mcp`.** Access requires a bearer token, which browsers do not attach automatically.

## Secrets and rotation

| Secret | Where | Rotation procedure |
| - | - | - |
| `BETTER_AUTH_SECRET` | `wrangler secret put` | Put new value, then clear `jwks` in D1 (`DELETE FROM jwks`) so new signing keys are minted; users reconnect |
| `CONFIRMATION_KEY` | `wrangler secret put` | Put new value; only in-flight 5-minute confirmations fail |
| `STRIPE_SECRET_KEY` | `wrangler secret put` | Roll key in Stripe Dashboard and update secret |
| `STRIPE_WEBHOOK_SECRET` | `wrangler secret put` | Roll webhook signing secret in Stripe Dashboard and update secret |
| `stockroom_app` password | Inside Hyperdrive config | Run `npm run db:app-password`, then update Hyperdrive via `npm run db:hyperdrive` |
| Neon owner URL | Git-ignored `.env.neon` / `.env.neon.staging` | Reset role password in Neon console and update local file |

## Reading the audit log

Run in the Neon SQL editor as owner (forced RLS requires setting `app.tenant_id` first):

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<orgId>', true);
SELECT at, user_id, tool, outcome, duration_ms
FROM inventory.audit_log
ORDER BY at DESC
LIMIT 50;
COMMIT;
```
