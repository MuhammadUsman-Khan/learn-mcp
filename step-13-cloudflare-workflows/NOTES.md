Live MCP URL: https://learn-mcp-step-13.muhammadusman-khan.workers.dev/mcp

# Step 13: Durable Jobs with Cloudflare Workflows

The step 12 server with a year-end sales report that runs as a Cloudflare Workflow and waits for an admin's approval.

New tools: `start_sales_report`, `get_report_status` and `approve_report`.

## How it works

Binding `SALES_REPORT`, Workflow `learn-mcp-step-13-sales-report`, class `SalesReport`. The run ID is the report's ID, and the params are the tenant envelope and the year.

| Step | What it does | Why a retry is safe |
| --- | --- | --- |
| `check-starter` | The record matches the envelope and the starter is still a member | Reads, and a refusal that applies only to a run still going |
| `read-month-01` to `12` | One month of orders per step, added up in SQL | Reads only, apart from setting the step's name |
| `compute` | Joins the twelve months | Pure arithmetic on saved results |
| `save-report` | Saves the report, status `awaiting_approval` | Updates the one row, only while it is `running` |
| `approval` (`waitForEvent`) | Waits up to 7 days | The instance sleeps and uses no CPU |
| `publish` | Reads both people's membership and role again, then publishes | Updates only a row that is `awaiting_approval` |

- **Who may do what.** Any member can start a report and sees their own runs. Admins see every run of their company, and only an admin can approve, including a report they started.
- **At publish time** the approver must still be an admin and the starter still a member, or the run ends `refused` with the reason. Demoting the starter does not matter, because any member may start a report.
- **The Neon `reports` row, not the instance, is the record** of owner and outcome, because Cloudflare deletes finished instance state after a few days.
- A step is tried 4 times. After that the row says `failed` and names the step.
- The report counts orders as they are when each month is read, so an order added during the run may or may not be in it.
- `step.sleep` is not used: no part of this job needs to wait for a time.

## Run and test

**Docker must be running** (the tests start a `pgvector/pgvector:pg18` container and remove it).

```powershell
npm install
npm run typecheck
npm test
```

`test/reports.test.ts` covers retries, a failed step, the timeout, removal and demotion mid-run, and another company's run. For `npm run dev`, copy `.dev.vars.example` to `.dev.vars` with a new `BETTER_AUTH_SECRET`.

To see a retry: `npm test` mocks `read-month-03` to fail twice, and the run still finishes. On a deployed run, the dashboard shows each step's attempts.

## Deploy

**First check the free limits.** This step needs 2 Hyperdrive configs (10 per account), 1 D1 database (10) and 1 Neon branch per project (10). Run `npx wrangler hyperdrive list` and `npx wrangler d1 list`, and delete resources of steps already graded if there is no room. With steps 6 to 12 all still there, there is not.

PowerShell, in this folder. This assumes the `step-12` Neon branches exist (see step 12's notes).

1. Neon branches, shared project and enterprise project:

```powershell
npx neonctl branches create --name step-13 --parent step-12 --project-id <shared project id>
npx neonctl branches create --name step-13 --parent step-12 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-13` branches' owner strings (direct, not pooled).
3. Apply the **new migration** `013_reports.sql`, then make the passwords and resources. The Workflow itself needs no command: the deploy creates it.

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-13-settings
npx wrangler d1 create learn-mcp-step-13-auth
npx wrangler queues create learn-mcp-step-13-order-imports
npx wrangler queues create learn-mcp-step-13-order-imports-dlq
```

4. Paste the four ids (two Hyperdrive, KV, D1) into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The new sign-in database has new company ids. In the Neon SQL editor, **on the `step-13` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy:

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-13-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env`, then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
```

Dashboard: **Workers & Pages > Workflows > learn-mcp-step-13-sales-report**, then a run to see each step, its attempts and the wait. Logs: `npx wrangler tail`. Check the CPU time of a run's steps there: the free plan allows 10 ms per step.

## Try in Claude and ChatGPT

Connect the URL above as a new connector, signed in as A (the company's admin). One message at a time.

1. "Start the sales report for 2026."
2. "Check on that report until it is built, and show me the figures." (It ends at `awaiting_approval`.)
3. "I have checked the figures. Approve the report."
4. "Check that it was published."

Signed in as B: "Check the status of report `<A's run ID>`." and "Approve report `<A's run ID>`." must both find nothing. As a member who is not an admin, approving must answer `403 Forbidden`.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing a report being started, checked until it is built, approved and shown as published (add more files if they do not fit). Crop out email addresses and ids.

Also needed: the tag `step-13-done` and the form entry.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and all 10 were already in use after step 11. As in step 12, both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`), and migration `013_reports.sql` was applied to step 11's shared Neon branch. The migration only adds `public.reports`, its index, RLS policy, and grants, so steps 11 and 12 keep working. The sign-in D1 database (`learn-mcp-step-13-auth`, 10th of 10 free D1 databases), settings KV namespace, queues (`learn-mcp-step-13-order-imports` and `-dlq`), and Workflow (`learn-mcp-step-13-sales-report`) are this step's own.

## Client support, checked 9–10 December 2026

- **Claude (web): works.** Started the 2026 sales report workflow (`learn-mcp-step-13-sales-report`), aggregated all 12 months (`PKR 4,969,650`, `122` orders, `1,650` units) to `awaiting_approval`, approved it as company admin, and verified final status `published` with matching figures. Screenshots: `claude.png` to `claude-4.png`.
- **ChatGPT (custom MCP server): works (verified 10 December 2026).** Started the 2026 sales report workflow (`chatgpt.png`), polled until `awaiting_approval` with full figures (`PKR 5,043,650`, `124` orders, `1,660` units — `chatgpt-2.png`), approved as admin (`chatgpt-3.png`), and verified final status `published` (`chatgpt-4.png`).

## Reflection

- What I learned: I learned how a Cloudflare Workflow runs multi-step background work, pauses to wait for an admin's approval without using CPU, and then publishes the final report.
- What was hard and how I got past it: Remembering to seed the new company's sales data before running the workflow mattered because the report aggregates real monthly orders across the year.
- What I will learn next on my own: I want to learn how Workflow step retries avoid duplicating work when a single month fails.



