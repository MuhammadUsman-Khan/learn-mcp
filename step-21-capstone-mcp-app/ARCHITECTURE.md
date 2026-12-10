# Architecture: boundaries every change stays inside

Coding agents write most changes here, so these rules govern the shape of Stockroom Inventory. `scripts/check-architecture.sh` checks them locally (`npm run check:architecture`) and CI runs it on every push.

**Status: agreed for Step 21.** An agent may propose a change to a rule, but never changes a rule and the code it governs in one commit.

## Layout

| Folder | What it is | May import |
| - | - | - |
| `src/` | The Cloudflare Worker (MCP server, OAuth gate, web pages, Stripe webhook) | `src/`, `db/databases.ts` |
| `src/tenant/` | Tenant context, Hyperdrive routing, tenant-scoped KV and DO names | `src/`, `db/databases.ts` |
| `widgets/` | Five React MCP App screens (`stock-table`, `reorder-form`, `po-card`, `dashboard`, `my-plan`) | `widgets/`, `src/shapes.ts` |
| `db/`, `scripts/`, `evals/` | Operator tools, migrations, seed data and evals (run in Node, never deployed) | `src/` files that Node can load |
| `test/` | Automated tests (Workers runtime + temporary Postgres) | anything |

## Rules

| Rule | Boundary | Allowed in | Why |
| - | - | - | - |
| R1 | Import the Postgres database driver | `src/db.ts` | One door to business data |
| R2 | Open a transaction or call `set_config` for `app.tenant_id` | `src/db.ts` (`forTenant`) | Row-level security depends on setting the company in every transaction |
| R3 | Reach a Durable Object (`USER_STATE`, `COMPANY_USAGE`) by name | `src/tenant/` | Object names are always derived from the verified company and user |
| R4a | Spell an `org:...` key | `src/tenant/` (and `src/db.ts` for a trace attribute) | Two companies can never share a key or object name |
| R4b | Read or write the KV cache (`CONFIG`) | `src/settings.ts`, wired in `src/index.ts` | One place to review cache keys and TTL |
| R5 | Read the `HYPERDRIVE` binding | `src/tenant/` | Only the tenant router resolves a company to a database connection |
| R6a | Read `BETTER_AUTH_SECRET` | `src/auth.ts`, `src/env.d.ts` | Few readers, fewer leaks |
| R6b | Read `CONFIRMATION_KEY` | `src/confirm.ts`, `src/env.d.ts` | Separate signing key for confirmations |
| R7 | Declare a company or user ID field in a Zod schema | `src/tenant/keys.ts`, `src/tenant/context.ts`, `src/identity.ts` | Tenant and user always come from the verified OAuth token, never tool input |
| R8 | Widgets import server code | `src/shapes.ts` only | Nothing server-side enters the client widget bundles |
| R9 | The Worker imports `scripts/`, `test/` or `evals/` | nowhere | Operator and test code is never deployed |

## Not checked by the text search

- Every SQL query filters on `org_id`, and every business table enables and forces row-level security (verified by `test/tenancy/isolation.test.ts` and `npm run test:queries` in RLS bypass mode).
- No registered tool input exposes a company or user ID (verified over live `tools/list` in `test/security.test.ts`).
- Tool logs and audit rows carry no arguments, results or secrets (verified in `test/security.test.ts`).
- `scripts/check-architecture.sh` documents the other limits of static text checks at the top of the file.
