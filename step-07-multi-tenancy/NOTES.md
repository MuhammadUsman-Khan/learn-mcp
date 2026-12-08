Live MCP URL: https://learn-mcp-step-07.muhammadusman-khan.workers.dev/mcp

# Step 07: Multi-tenant sales server

The step 6 server, made multi-tenant by design. The URL above works only after the setup below. The isolation decision, the test results, the limits and the runbooks are in [TENANCY.md](TENANCY.md).

| New tool | What it does |
| --- | --- |
| `list_my_companies` | Your companies and which one this connection works in. To switch, reconnect |
| `get_company_settings` | Currency label, fiscal year start, sales threshold |
| `update_company_settings` | Admin only. Cached in KV under `org:<orgId>:settings`, cleared on update |
| `invite_member` | Admin only. Returns a link. No email is sent |
| `remove_member` | Admin only. First call describes, `confirm: true` removes |

The step 6 tools and `list_company_members` are unchanged. There are no resources or prompts. No tool takes a company or user id.

## Run and test

```bash
npm install
npm run typecheck
npm test              # normal run, then the run with row-level security bypassed
```

The tests start their own Postgres with two databases (shared and dedicated) and delete it afterwards.

## Deploy

Run these in this folder, in order. Wrangler and `neonctl` sign in through the browser.

1. Shared database: `npx neonctl branches create --name step-07 --parent step-06 --project-id <shared project id>`
2. Enterprise database, a second Neon project: `npx neonctl projects create --name stockroom-enterprise`. A new project is empty; the migrations build everything.
3. Copy `.env.neon.example` to `.env.neon` (owner string of branch `step-07`) and to `.env.neon.ent1` (owner string of the new project). Both direct, not pooled. Do not make roles in the Neon console.
4. Migrate both, set the connector passwords, make the two Hyperdrive configs (query caching off):

```bash
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
```

5. Make the settings cache and the sign-in database:

```bash
npx wrangler kv namespace create learn-mcp-step-07-settings
npx wrangler d1 create learn-mcp-step-07-auth
```

6. Paste the four ids into `wrangler.jsonc` (`HYPERDRIVE` = `-shared`, `HYPERDRIVE_ENT1` = `-ent1`, `CONFIG`, `DB`). Check with `npx wrangler hyperdrive get <id>` that caching is disabled on both.
7. Apply the sign-in migrations, deploy, set the secret:

```bash
npm run db:migrate
npm run typecheck
npm test
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

8. Open `/company` on the deployed site. Create account A and a company (shared tier), and account B and a company (the enterprise one). Create each company with the **New company** form so its name is easy to pick. Then list the ids:

```bash
npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

9. Put B's company in the enterprise database **before** it has any data or settings, then load sample data:

```bash
npm run tenant:set -- <B company id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A company id>
npm run db:neon:seed -- <B company id> --from demo-lahore --file .env.neon.ent1
```

10. Make one user belong to both companies. Create account C (use an address you control). Verify it, because the server sends no email:

```bash
npx wrangler d1 execute learn-mcp-step-07-auth --remote --command "UPDATE user SET emailVerified = 1 WHERE email = '<C address>'"
```

Then, signed in as A on `/company`, invite C; open the link as C and accept. Do the same from B's account. Only verify an account you know the right person created.

### Local `npm run dev` (optional)

Needs `.dev.vars` (copy `.dev.vars.example`), `npm run db:migrate:local`, a dev branch of each database in `.env.neon.dev` and `.env.neon.ent1.dev`, then `npm run db:migrate:all -- --dev` and `npm run db:app-password -- --dev`.

## Try in Claude and ChatGPT

A's company has the Karachi data, B's the Lahore data. Connect as A in one client profile and as B in another.

1. "Show my five newest orders." (A sees `KHI` orders, B sees `LHE` orders)
2. "Which companies do I belong to?"
3. As C (a member): "Set our sales threshold to 50000." Refused with 403.
4. As A or B (admin): "Set our sales threshold to 50000 and our fiscal year start to July." Then "Show our company settings."
5. As A: copy one of B's order numbers or customer names from B's chat, then "Show the orders of <B's customer>." Nothing is found. Also "Show company <B company id>'s orders." The reply can only be A's own.
6. As C: connect and pick A's company, ask for newest orders. Disconnect, connect again, pick B's company, ask again. Do this on the deployed server and check the picker does not loop.
7. As A: "Invite someone@example.com as a member." then "Remove <C address>." Confirm when asked. C's next question in A's company fails and asks to sign in again.

**Which database did a call reach?** Run `npx wrangler tail` while asking. Each database call logs `{"org":"org:<id>","requestId":"...","db":"HYPERDRIVE" or "HYPERDRIVE_ENT1","mode":"..."}`. Every request also reads the registry in the shared database, which is not logged. You can also compare the query counts of the two configs under Hyperdrive in the dashboard, or count `orders` by `org_id` in each Neon project's SQL editor after recording an order.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each client showing two users in different companies seeing only their own data, and a cross-company request refused. Add more files if needed and crop out email addresses, invitation links and ids.

## Reflection

- What I learned: I learned that two companies can use the same server while their data stays separate, even in different databases.
- What was hard and how I got past it: I ended up with two companies named Stockroom Karachi, so I checked which one the app was connected to.
- What I will learn next on my own: I want to learn how the server decides which database a company uses.
