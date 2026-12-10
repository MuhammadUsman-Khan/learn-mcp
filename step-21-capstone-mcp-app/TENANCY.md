# Tenancy decision record (Stockroom Inventory)

## Isolation model decision

Stockroom Inventory uses **shared tables with forced row-level security (RLS)** in a dedicated `inventory` schema inside Neon Postgres (`inventory.suppliers`, `products`, `supplier_products`, `purchase_orders`, `purchase_order_lines`, `stock_movements`, `company_settings`, `audit_log`, `company_plans`, `stripe_refs`, `stripe_events`).

Why shared tables with forced RLS (and why dedicated enterprise databases were left out):

- **Target customer fit:** Small distributors and retailers (5–30 staff) do not require physical database separation and are price-sensitive.
- **Defense in depth:** Every query filters explicitly on `org_id = $1`, every primary/foreign key is composite on `(org_id, ...)`, the Worker connects as `stockroom_app` (`NOSUPERUSER NOBYPASSRLS`), and every table has `ENABLE` + `FORCE ROW LEVEL SECURITY` failing closed when `app.tenant_id` is unset.
- **Low operational overhead:** One migration run, one Hyperdrive connection pool, and `src/tenant/database.ts` remains a clean router seam if an enterprise customer later pays for a dedicated Neon project.

## Roles and permissions

| Role in Better Auth | Stockroom label | Capabilities |
| - | - | - |
| `owner` / `admin` | Manager | All read & write inventory tools; approve any PO regardless of amount; cancel POs; update company settings (`currency`, `approval_limit`); list/invite/remove members; upgrade billing plan |
| `member` | Staff | All read tools; create POs; build/view/clear/submit own PO draft; approve POs only when `total <= company_settings.approval_limit`; receive approved deliveries; record stock movements (write-offs require confirmation) |

## Where tenant boundaries are enforced

| Layer | Enforcement |
| - | - |
| `/mcp` gate (`src/index.ts`) | Reads `sub` and `org_id` from verified JWT; calls `resolveTenant(env, userId, orgId)` against D1 on every request to confirm current membership and role |
| Postgres (`src/db.ts`) | `forTenant()` opens a transaction, executes `SET LOCAL search_path = inventory` and `SELECT set_config('app.tenant_id', $1, true)`, and runs parameterized queries as `stockroom_app` |
| KV settings cache (`src/settings.ts`) | Keyed strictly via `tenantKey(ctx, "settings")` → `org:<orgId>:settings` (5-minute TTL, deleted on write) |
| User Durable Object (`src/tenant/user-state.ts`) | Named `org:<orgId>:user:<userId>` — isolates PO drafts, rate-limit buckets, and single-use confirmation nonces per person per company |
| Billing Durable Object (`src/tenant/billing.ts`) | Named `org:<orgId>` — isolates monthly unit counters per company |
| Stripe webhooks (`src/billing/webhook.ts`) | Resolves company only from server-written `stripe_refs` via `webhook_lookup` RLS policy (`app.stripe_ref`), never trusting client-editable metadata |
| Web pages (`/company`, `/billing/*`) | Uses Better Auth browser session and checks active organization membership |

No MCP tool accepts a company ID or user ID in its input schema (verified by `scripts/check-architecture.sh` R7 and `test/security.test.ts`).

## Invitations and operator verification

No outbound email provider is wired in this build. An invited user can accept an invitation only when signed in with the matching email **and** marked verified in D1:

```bash
npx wrangler d1 execute learn-mcp-step-21-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = '<address>'"
```

Confirm out-of-band that the real user owns the email before running that command.

## Offboarding a company

Organization deletion is disabled in the UI so D1 and Neon cannot drift. To close a company after exporting its records:

1. In D1 (`learn-mcp-step-21-auth`), revoke tokens and delete the org:
   - `DELETE FROM oauthAccessToken WHERE referenceId = '<orgId>'`
   - `DELETE FROM oauthRefreshToken WHERE referenceId = '<orgId>'`
   - `DELETE FROM oauthConsent WHERE referenceId = '<orgId>'`
   - `DELETE FROM organization WHERE id = '<orgId>'`
2. In KV (`CONFIG`), delete `org:<orgId>:settings`.
3. In Neon (as owner, after `SELECT set_config('app.tenant_id', '<orgId>', true)`), delete rows `WHERE org_id = '<orgId>'` from: `stock_movements`, `purchase_order_lines`, `purchase_orders`, `supplier_products`, `products`, `suppliers`, `company_settings`, `audit_log`, `stripe_events`, `stripe_refs`, `company_plans`.
4. Cancel any active Stripe subscription in the Stripe Dashboard.

## Known limits

- KV settings cache is eventually consistent for up to ~60 seconds across edge PoPs (bounded by a 5-minute TTL).
- Two admins calling `remove_member` on each other at the exact same millisecond could theoretically leave a company without an admin.
- Enterprise dedicated-database isolation is intentionally omitted for this product tier (see `NOTES.md`).
