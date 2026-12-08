Live MCP URL: https://learn-mcp-step-06.muhammadusman-khan.workers.dev/mcp

# Step 06: Production data tools on Neon

The step 5 sales server, now reaching Neon through Hyperdrive as a least-privilege role, with row-level security forced on every business table. The URL above works only after the setup under "Deploy".

| Tool | What it does |
| --- | --- |
| `list_orders` | Orders newest first, with items and totals. Filters: dates, customer, product. Cursor pages of up to 25 |
| `get_sales_summary` | Orders, units and revenue by month, product or customer |
| `create_order` | Records an order and its items in one transaction, at today's list price. The only tool that writes |
| `describe_schema`, `answer_business_question`, `compare_designs`, `list_company_members` | From steps 4 and 5 |

No tool takes a company, a user or SQL. `create_order` takes names, not database ids, and never a price.

## Run and test

```bash
npm install
npm run typecheck
npm test              # both runs below, on a temporary Postgres that is deleted afterwards
npm run test:queries  # only the bypass run
```

`npm run dev` also needs `.dev.vars` (copy `.dev.vars.example`), `npm run db:migrate:local`, and `.env` with the dev branch's connector address (step 4 below).

## Deploy

1. In Neon, create the branch `step-06` from `step-05`: `npx neonctl branches create --name step-06 --parent step-05 --project-id <project id>` (or use the console). Do **not** make a role in the console: it would get `BYPASSRLS`.
2. Copy `.env.neon.example` to `.env.neon` and paste the `step-06` branch's owner connection string, direct (not pooled).
3. `npm run db:neon:migrate`. This makes the `stockroom_app` role and the policies.
4. Create the dev branch: `npx neonctl branches create --name step-06-dev --parent step-06 --project-id <project id>`. Put its owner string in `.env.neon.dev`.
5. Give the connector role a password on each branch (nothing is printed):

```bash
npm run db:app-password                                     # step-06  -> .env.app
npm run db:app-password -- --file .env.neon.dev --out .env  # dev      -> .env
```

6. Create Hyperdrive and the sign-in database, and paste both ids into `wrangler.jsonc`:

```bash
npx wrangler login
npm run db:hyperdrive                              # connector role, query caching off
npx wrangler hyperdrive get <hyperdrive id>        # check that caching shows as disabled
npx wrangler d1 create learn-mcp-step-06-auth
npm run db:migrate
```

7. Deploy and set the sign-in secret:

```bash
npm run typecheck
npm test
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

8. Open `/company` on the deployed site and create your account. This step has a new sign-in database, so your company has a new id:

```bash
npx wrangler d1 execute learn-mcp-step-06-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
npm run db:neon:seed -- <company id>
```

The Worker holds no database connection string: only the Hyperdrive binding. No `DATABASE_URL` secret is ever set on this Worker.

**Did it go through Hyperdrive?** In the Cloudflare dashboard open Hyperdrive, `learn-mcp-step-06`, Metrics: the query count rises after you use a tool, and nothing is served from cache.

## Verify an invited account

The server sends no email, so an invitation can be accepted only by a signed-in user whose email matches and is marked verified. Password sign-ups are never verified, so the operator does it by hand in D1:

```bash
npx wrangler d1 execute learn-mcp-step-06-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = '<address>'"
```

(Use `--local` for `npm run dev`.) Anyone can register any address first, so verify an account only after confirming that the owner of the address created it.

## Try in Claude and ChatGPT

For a company seeded from `demo-karachi`:

1. "Show me my five newest orders." then "Show the next page."
2. "List Al-Noor Traders' orders from November 2026."
3. "Summarize sales by month for the last three months." (November 464,310; October 398,980; September 391,990)
4. "Which three products earned the most?" (White Sugar 50 kg first, PKR 1,796,000)
5. "Record an order for Al-Noor Traders: 2 Basmati Rice 25 kg and 1 White Sugar 50 kg." Then "Show my newest order."
6. "Record an order for Al-Noor Traders for 1 Green Tea." (refused, nothing saved)

The figures in 3 and 4 change after you create orders. `claude.png` and `chatgpt.png` must each show paging through orders and creating an order.

## How the data stays apart

- **Two roles.** The owner runs migrations and seeds. The Worker is `stockroom_app`: it can read business tables and insert into `orders` and `order_items`. It cannot update, delete, truncate or change the schema, and has no `BYPASSRLS`. The step asks for "read and write"; I grant only the writes a tool uses.
- **One helper.** `forTenant` in `src/db.ts` opens a transaction, calls `set_config('app.tenant_id', $1, true)` with the company from the token, and commits. It is the only code that connects.
- **Forced policies** with `USING` and `WITH CHECK` on all ten tables that have `org_id`. With no company set, no row matches.
- **Queries still filter on `org_id`**, and joins match it, so there are two guards.
- **Neon's owner role bypasses row-level security**, even when it is forced. That is why the Worker never uses it, and why the seed script still filters by company. The tests use an owner without that right, to show that `FORCE` binds it.
- **Pooling.** Hyperdrive keeps connections to Neon open and lends one for each transaction. A session-wide `SET` could stay on a shared connection; a transaction-local setting cannot.
- **Caching off.** Hyperdrive's cache is keyed on the query and its parameters, not on `app.tenant_id`, so a cached result could be served to another company.
- **Outside the rows:** every key includes the company; another company's customer or product gives the same "not found" as a missing one; order numbers (`NEW-00001`) are counted per company; errors to the model are fixed text and logs hold only the error code.

## Which check catches which bug

Each bug was planted, the tests run, and the bug removed.

| Planted bug | `vitest run` | `npm run test:queries` |
| --- | --- | --- |
| `WITH CHECK (true)` on `orders` | Caught (`rls.test.ts`, 3 tests) | Passes: policies are bypassed there |
| `list_orders` queries outside `forTenant` | Caught: it sees no rows, and the one-importer test fails | Tests pass (only the planted code's own socket errors) |
| `list_orders` without `o.org_id = $1` | **Not caught**: all 103 tests pass | Caught (`matrix.test.ts`, `orders.test.ts`, 6 tests) |

The third bug is the one the normal matrix cannot see, because row-level security still hides the other company's rows. The bypass run gives the Worker a superuser, so only the queries' own filters are left.

## Sign-in fixes since step 5

- Removing a member deletes their app connections for that company, so an old refresh token stays dead if they are invited back.
- Admins see pending invitations on `/company` and can cancel them.
- A new company may not carry a logo or metadata, and its slug is limited to 64 characters.

## Known limits

- `create_order` is not idempotent: a repeated call records a second order.
- Any member of a company may record orders. There is no tool to change or cancel one, or to add customers or products.
- Names must match exactly (letter case aside).
- The bypass run only catches a missing filter in queries whose results the tests check.
- Local tests connect to Postgres directly, so pooling is only exercised after deploy.
- Anyone can create an account (as in step 4). A new company has no sales data until you seed it.
- Password hashing uses more CPU than the free Workers plan's 10 ms limit (see step 4).

## Reflection

- What I learned: I learned how the database itself stops one company from seeing another company's rows.
- What was hard and how I got past it: Following several steps in a row, like paging and then recording an order, was confusing at first, so I sent them one at a time.
- What I will learn next on my own: I want to understand what row-level security does in simple SQL.
