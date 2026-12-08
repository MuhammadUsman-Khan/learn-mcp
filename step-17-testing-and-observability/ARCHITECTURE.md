# Architecture: the boundaries every change stays inside

Coding agents write most changes here, so these rules govern the shape of the server (book lesson 15.10). `scripts/check-architecture.sh` checks them and CI runs it on every push.

**Status: proposed from what the code does today. The owner decides each rule.** An agent may propose a change to a rule, but never changes a rule and the code it governs in one commit.

## Layout

| Folder | What it is | May import |
| - | - | - |
| `src/` | The Worker | `src/`, `db/databases.ts` |
| `src/tenant/` | Tenant context, database routing, key and object names | `src/`, `db/databases.ts` |
| `widgets/` | React screens, run in the client's sandbox | `widgets/`, `src/shapes.ts` |
| `db/`, `scripts/`, `evals/` | Operator tools, run in Node, never deployed | `src/` files that Node can load |
| `test/` | Tests | anything |

## Rules

| Rule | Boundary | Allowed in | Why |
| - | - | - | - |
| R1 | Import the database driver | `src/db.ts` | One door to the data |
| R2 | Open a transaction, or call `set_config` to set the tenant | `src/db.ts` (`forTenant`) | Row-level security depends on the company being set in every transaction |
| R3 | Reach a Durable Object by name | `src/tenant/` | The name comes from the verified company and user |
| R4a | Spell an `org:...` key | `src/tenant/` (and `src/db.ts`, for a trace attribute) | Two companies can never share a name |
| R4b | Use the KV cache | `src/settings.ts`, wired in `src/index.ts` | One place to review cache keys |
| R5 | Read a Hyperdrive binding | `src/tenant/` | Only the router turns a company into a database |
| R6 | Read `BETTER_AUTH_SECRET` / `CONFIRMATION_KEY` | `src/auth.ts` / `src/confirm.ts` | Few readers, fewer leaks |
| R7 | Declare a company or user id field in a Zod schema | the tenant envelope, tenant context and identity | The company comes from the token, never from tool input |
| R8 | Widgets import server code | `src/shapes.ts` only | Nothing server-side reaches the browser bundle |
| R9 | The Worker imports `scripts/`, `test/` or `evals/` | nowhere | Operator and test code is not deployed |

The README's example says only the tenant module opens a transaction. In this code the one transaction helper is `src/db.ts`, because the Node scripts load it too, so R1 and R2 name that file.

## Not checked by the search

- Every business statement filters on `org_id`, and every business table forces row-level security (the tenancy tests and `npm run test:queries` check this).
- Background handlers re-check membership and role before each consequential action (tests).
- No tool input names a company or user (also checked over `tools/list` in `test/observability.test.ts`).
- Logs and spans carry no arguments, results or secrets (tests cover the tool log; review covers the rest).

The top of the script lists what a text search cannot catch.
