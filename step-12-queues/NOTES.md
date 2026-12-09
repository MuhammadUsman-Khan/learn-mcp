Live MCP URL: https://learn-mcp-step-12.muhammadusman-khan.workers.dev/mcp

# Step 12: Background Work with Queues

The step 11 server with a bulk order import that runs on Cloudflare Queues.

New tools: `bulk_import_orders` (company admins only) and `get_import_status` (your own imports only).

## How it works

- CSV header `customer,order_date,product,quantity`, one row per order, at most 500 rows and 64 KB. A file with a wrong header or shape is refused whole; a bad value fails only its row.
- The tool saves an `imports` record, sends messages of 50 rows with the tenant envelope (`orgId`, `userId`, `requestId`) and answers with the import ID.
- Before writing each message's rows, the consumer reads the person's membership and role again. If they were removed or demoted, the import is marked `refused` and nothing more is written. Rows already written stay. Getting the role back does not restart it.
- Retries are safe: each row is recorded once in `import_rows` (company, import, row number), in the same transaction as its order, and the order's `source_key` is unique.
- A database or D1 error retries the message after 30 seconds. A bad row, a malformed message or an unknown import is not retried.
- The dead-letter consumer marks a given-up message's rows failed, so the import still ends. It never changes a row that is done.
- An import still unfinished after 24 hours (the free plan's message retention) is reported as `stalled`.
- Importing the same CSV twice records the orders twice: they are two imports.

## File uploads, later

Today the CSV passes through the model's context, so it must stay small. With MCP's File Uploads extension (experimental), `bulk_import_orders` would hand the client a pre-signed upload URL for Cloudflare R2 under an `org:<orgId>:imports/<importId>` key, the file would never pass through the model, and the Worker would read it from R2, check it and queue the same messages.

## Run and test

**Docker must be running** (the tests start a `pgvector/pgvector:pg18` container and remove it).

```powershell
npm install
npm run typecheck
npm test
```

`test/imports.test.ts` covers duplicates, bad rows, the dead-letter queue, removal and demotion mid-run, and forged envelopes.

## Deploy

**First check the free limits.** This step needs 2 Hyperdrive configs (10 per account), 1 D1 database (10) and 1 Neon branch per project (10). Run `npx wrangler hyperdrive list` and `npx wrangler d1 list`, and delete resources of steps already graded if there is no room.

PowerShell, in this folder. This assumes the `step-11` Neon branches exist (see step 11's notes).

1. Neon branches, shared project and enterprise project:

```powershell
npx neonctl branches create --name step-12 --parent step-11 --project-id <shared project id>
npx neonctl branches create --name step-12 --parent step-11 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-12` branches' owner strings (direct, not pooled).
3. Apply the **new migration** `012_imports.sql`, then make the passwords and resources, **including the two new queues**:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-12-settings
npx wrangler d1 create learn-mcp-step-12-auth
npx wrangler queues create learn-mcp-step-12-order-imports
npx wrangler queues create learn-mcp-step-12-order-imports-dlq
```

4. Paste the four ids (two Hyperdrive, KV, D1) into `wrangler.jsonc`. Queues need no id. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The new sign-in database has new company ids. In the Neon SQL editor, **on the `step-12` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy:

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-12-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env`, then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
```

Dashboard: **Storage & Databases > Queues**, then each of the two queues (backlog, consumer and metrics). Logs of the consumer: `npx wrangler tail`.

## Try in Claude and ChatGPT

Connect the URL above as a new connector, signed in as A (the company's admin). One message at a time.

1. Paste this:

```text
Import these orders exactly as they are, bad rows included:
customer,order_date,product,quantity
Al-Noor Traders,2026-12-01,Basmati Rice 25 kg,2
saddar@kiryana.example,2026-12-02,White Sugar 50 kg,1
Nobody Stores,2026-12-02,White Sugar 50 kg,1
Al-Noor Traders,2026-02-30,Basmati Rice 25 kg,1
Al-Noor Traders,2026-12-03,Moon Cheese,1
Al-Noor Traders,2026-12-03,White Sugar 50 kg,0
```

2. "Check the import. Is it finished, and which rows failed and why?" (2 done, 4 failed. Ask again after a few seconds if it is still running.)
3. "List the latest 3 orders."

Signed in as B: "Check the status of import `<A's import ID>`." must find nothing. As a member who is not an admin, an import must answer `403 Forbidden`.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing a bulk import being started and its status with the failed rows (add more files if one does not fit). Crop out email addresses and ids.

Also needed: the tag `step-12-done` and the form entry.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and all 10 were in use after step 11. So this step has no config or Neon branch of its own: both database bindings in `wrangler.jsonc` use step 11's config, and migration `012_imports.sql` was applied to step 11's Neon branch. The migration only adds two tables (`imports`, `import_rows`) and their grants, so step 11 keeps working. The sign-in database, settings cache and both queues (`learn-mcp-step-12-order-imports` and `-dlq`) are this step's own. This breaks the course's one-branch-per-step rule, and I chose it over deleting an earlier step's connection.

## Client support, checked 9 December 2026

- **Claude (web): works.** A 6-row CSV bulk import with 2 valid rows and 4 intentionally bad rows ran through Cloudflare Queues. `get_import_status` reported 2 rows recorded (`Al-Noor Traders` and `saddar@kiryana.example`) and 4 rows failed with exact per-row reasons (missing customer, invalid date `2026-02-30`, missing product, quantity `0`), and `list_orders` displayed `NEW-00001` (PKR 15,600) and `NEW-00002` (PKR 7,400). Screenshots: `claude.png` to `claude-3.png`.
- **ChatGPT: deferred / not tested yet.** ChatGPT failed to expose connector actions from step 10 onward despite sign-in succeeding; ChatGPT testing for step 12 is deferred until that client issue is investigated at the end, so there is no `chatgpt.png` for this step.

## Reflection

- What I learned: I learned how a bulk CSV import can run in the background with Cloudflare Queues so valid rows succeed while bad rows fail individually with clear reasons.
- What was hard and how I got past it: My first import failed every row because my new Step 12 company had no seeded customers yet; once the sample data was loaded, the 2 valid rows succeeded and the 4 bad rows failed as expected.
- What I will learn next on my own: I want to learn how the dead-letter queue handles messages that fail repeatedly.



