# Tenancy decision record

## The three isolation models

| | Shared tables with row-level security | Schema per company | Database or Neon project per company |
| --- | --- | --- | --- |
| Isolation | Policies and query filters. One missed policy matters | Names and grants. A wrong `search_path` crosses over | Separate data and credentials |
| Cost | One database for everyone | One database, many objects | A project (compute, config, secrets) per company |
| Migrations | Once | Once per schema | Once per database |
| Noisy neighbours | Shared compute | Shared compute | Own compute with a separate project |
| Backups and restore | All companies together | All together. One schema is a manual restore | Per company |
| Compliance | Hard to show physical separation | The same | Can show separation, and choose a region |
| Connections | One pool | One pool, but the schema must be set per transaction | One Hyperdrive config per database |

## Decision

- **Most companies: shared tables with row-level security** (step 6). Cheap, one migration run, and two guards: the query's `org_id` filter and the forced policy.
- **Enterprise tier: a separate Neon project**, reached through its own Hyperdrive config. A second database in the same project is cheaper, but shares compute and the connector role's password.
- **Schema per company: rejected.** It has most of the migration cost of a database per company without its isolation.

The `tenants` table in the shared database says where a company lives. No row means shared. The operator sets it (`npm run tenant:set`) before the company has data. The Worker can only read it.

## Where company data is touched

| Place | How it gets the company |
| --- | --- |
| `/mcp` gate | Company from the verified token. Membership and role from D1, tier from the registry, on every request (`src/tenant/context.ts`) |
| Sales tools and settings | The tenant context. `forTenant` sets `app.tenant_id` for one transaction on the routed database |
| Company tools | The context's `orgId` in every D1 query and adapter call |
| Resources and prompts | The server has none |
| KV | `tenantKey(ctx, "settings")` = `org:<orgId>:settings` |
| Logs | `org:<orgId>`, request id and database binding. No row data |
| Web pages (`/company`) | Browser session, with membership checked for the chosen company |
| Later: Durable Objects, queues, Workflows, tasks, events | `tenantObjectName(ctx)` and `TenantEnvelope` |

No tool accepts a company or user id. A token speaks for one company for its whole life. To switch, the user reconnects.

## Test results

`npm test` on a temporary Postgres with two databases (shared and dedicated), both built by the same migrations. The table below is the step 7 record; step 8 adds `test/search.test.ts` and keeps passages and product vectors under the same two guards. Step 9 adds the widgets and `test/widgets.test.ts`; the screens hold no company data and every tool they call takes the company from the token. Acme and Gamma share a database, Beta has its own. Step 10 adds the `company_playbook` table under the same two guards, `test/skills.test.ts` and a dedicated-database case in `test/tenancy/isolation.test.ts`: 172 tests passed, and 136 passed with 36 skipped when row-level security is bypassed. Step 11 adds one Durable Object per person per company (draft order and write limit), named `org:<orgId>:user:<userId>` by `src/tenant/user-state.ts`, and `orders.source_key` under the same guards; `test/drafts.test.ts` and a dedicated-database draft case in the isolation suite cover them: 189 tests passed, and 153 passed with 36 skipped when row-level security is bypassed.

| Run | Result |
| --- | --- |
| Normal | 10 files, 134 tests passed |
| Row-level security bypassed (`npm run test:queries`) | 9 files passed, 1 skipped; 102 tests passed, 32 skipped (the ones that test the policies) |

`test/tenancy/` tries: every tool with another company's ids slipped into the arguments, guessed order positions and names, resource and prompt requests, KV keys, queries with no `WHERE`, a company you do not belong to, an edited token, access after removal and demotion, an unknown database binding, and invitations to an unverified or different email.

Planted bugs, each removed afterwards:

| Planted bug | Run of `test/tenancy/` | Result |
| --- | --- | --- |
| `list_orders` without `o.org_id = $1` | Bypassed | Caught, 2 tests failed |
| Router sends every company to the shared database | Normal | Caught: the suite fails during setup (the enterprise company's data is not found), 22 tests not run |
| Settings cached under `settings`, without the company | Normal | Caught, 3 tests failed |

The first bug is invisible to the normal run, because row-level security still hides the rows. That is why `npm test` runs both.

## Invitations, and their limit

The server sends no email, so it cannot prove that anyone owns an address. An invitation can be accepted only by a signed-in user whose email matches **and is marked verified**. Password sign-ups are never verified, so the operator does it by hand:

```bash
npx wrangler d1 execute learn-mcp-step-17-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = '<address>'"
```

(Use `--local` for `npm run dev`.) Anyone can register any address first, so verify an account only after confirming that the owner of the address created it. A client would need real email verification or single sign-on.

`invite_member` and `remove_member` write through Better Auth's database adapter, which skips the plugin's endpoint checks and hooks. The rules are repeated in `src/members.ts`; check them when you upgrade Better Auth.

## Closing a company

Organization deletion is disabled, and D1 and Neon cannot share a transaction, so closing is a manual runbook, run by the operator in this order. Export anything the company is owed first.

1. D1 (this ends all access on the next call), for each statement `npx wrangler d1 execute learn-mcp-step-17-auth --remote --command "..."`:
   - `DELETE FROM oauthAccessToken WHERE referenceId = '<org id>'`
   - `DELETE FROM oauthRefreshToken WHERE referenceId = '<org id>'`
   - `DELETE FROM oauthConsent WHERE referenceId = '<org id>'`
   - `DELETE FROM organization WHERE id = '<org id>'` (members and invitations go with it)
2. KV: `npx wrangler kv key delete "org:<org id>:settings" --binding CONFIG --remote`
3. The company's database, in the Neon SQL editor, in this order, each with `WHERE org_id = '<org id>'`: `policy_documents` (its passages go with it), `imports` (its rows go with it), `reports`, `order_items`, `orders`, `products`, `categories`, `customers`, `company_settings`, `company_playbook`, `staging.flat_sales`. For an enterprise company, delete its Neon project instead, then its Hyperdrive config and binding.
4. The shared database: `DELETE FROM tenants WHERE org_id = '<org id>'`.

## Not built, and known limits

- **Per-company single sign-on (optional):** not built.
- **Per-company limits:** only settings are per company. Rate limits arrive with Durable Objects in step 11; until then one company can slow the shared database, apart from the 10 second statement timeout.
- **Settings:** the currency is a label. Sales figures stay in PKR, and no tool uses the threshold yet. KV can serve an old copy for about a minute in other locations, and a read that races an update can keep one for up to 5 minutes.
- **Enterprise separation covers business data only.** Sign-in data (D1) and the settings cache (KV) are shared Cloudflare stores.
- Every request reads the registry, so if the shared database is down, enterprise companies are refused too (503).
- Two admins removing each other at the same instant could leave a company with no admin.
- Moving a company between tiers does not move its rows.
