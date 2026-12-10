Live MCP URL: https://learn-mcp-step-14.muhammadusman-khan.workers.dev/mcp

# Step 14: Long-Running Work with Tasks

The step 13 server with the sales report exposed as an MCP task (`io.modelcontextprotocol/tasks`).

New: the `generate_sales_report` tool, `tasks/get`, `tasks/update`, `tasks/cancel` and the `TaskStatus` widget. `start_sales_report`, `get_report_status` and `approve_report` stay as the fallback.

## Client support

From the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 8 December 2026: Tasks is marked for Claude (web) and Claude Code, and not for Claude Desktop or ChatGPT. Check it again before you submit. Clients without Tasks get a run ID and use `get_report_status`.

## How it works

SDK `@modelcontextprotocol/server` 2.4.0 has no Tasks support, so `src/reports/tasks.ts` adds the three methods itself, following the [specification](https://github.com/modelcontextprotocol/ext-tasks/blob/main/specification/2026-07-28/tasks.md). The task ID is the report ID and the Workflow instance ID, and every answer is read from the `reports` row in Neon.

| Run | Task status |
| --- | --- |
| Building | `working`, with "Reading month 3 of 18" |
| Over 12 months, not yet confirmed | `input_required`, with a form |
| Figures saved (whether or not an admin has approved) | `completed`, with the report |
| A step failed 4 times | `failed` |
| Cancelled, declined, not confirmed within 1 day, or owner removed | `cancelled`, with the reason |

- **A report can cover 1 to 36 months.** More than 12 asks first.
- **A task belongs to the person who started it, in their company.** Anyone else, admins included, gets `Task not found`. Admins see colleagues' runs with `get_report_status`.
- **Authority at run time.** The Workflow reads the owner's membership again when the answer arrives. A removed owner's task is cancelled. A removed owner cannot answer at all (401), and the task is then cancelled when the one-day wait ends, not at the moment of removal. A demoted owner may still confirm, because any member may run a report. Publishing still needs an approver who is an admin at that moment.
- **Cancel** marks the row first, then terminates the Workflow run. A completed task cannot be cancelled.
- **No Tasks, or no elicitation forms:** a large report is refused with its size, and runs only on a second call with `confirm_large: true`.
- Not built: `notifications/tasks` (clients poll).

## Run and test

**Docker must be running** (the tests start a `pgvector/pgvector:pg18` container and remove it).

```powershell
npm install
npm run typecheck
npm test
```

`test/tasks.test.ts` covers the task lifecycle, confirmation, cancellation, another company's task, removal and demotion mid-run, and the fallback.

## Deploy

**First check the free limits.** This step needs 2 Hyperdrive configs (10 per account), 1 D1 database (10) and 1 Neon branch per project (10). Run `npx wrangler hyperdrive list` and `npx wrangler d1 list`, and delete resources of steps already graded if there is no room.

PowerShell, in this folder. This assumes the `step-13` Neon branches exist.

1. Neon branches, shared project and enterprise project:

```powershell
npx neonctl branches create --name step-14 --parent step-13 --project-id <shared project id>
npx neonctl branches create --name step-14 --parent step-13 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-14` branches' owner strings (direct, not pooled).
3. Apply the **new migration** `014_report_tasks.sql`, then make the passwords and resources:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-14-settings
npx wrangler d1 create learn-mcp-step-14-auth
npx wrangler queues create learn-mcp-step-14-order-imports
npx wrangler queues create learn-mcp-step-14-order-imports-dlq
```

4. Paste the four ids (two Hyperdrive, KV, D1) into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The new sign-in database has new company ids. In the Neon SQL editor, **on the `step-14` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy (this also creates the Workflow `learn-mcp-step-14-sales-report`):

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-14-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env`, then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
```

## Try in Claude and ChatGPT

Connect the URL above as a new connector, signed in as A. One message at a time.

1. "Generate the sales report from January 2026 to December 2026, and show me the result when it is ready."
2. "Generate the sales report from July 2025 to December 2026." Claude with Tasks should show a confirmation form; other clients should tell you the size and ask. Say yes.
3. "Check on that report."
4. "Generate the sales report from January 2025 to December 2026." Cancel it while the form is open (or answer no), then ask "Was that report run?"
5. "I have checked the figures of the report from step 1. Approve it."

Signed in as B: "Check the status of report `<A's run ID>`." must find nothing.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing a report running and then finished (add more files if needed, for example the confirmation form). In ChatGPT it runs through the fallback tools, so also keep this note on client support. Crop out email addresses and ids.

Also needed: the tag `step-14-done` and the form entry.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and 10 D1 databases, and all 10 of each were already in use after step 13. Both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) with the backwards-compatible migration `014_report_tasks.sql` applied to step 11's shared Neon branch, and `DB` reuses step 13's auth D1 database (`learn-mcp-step-13-auth`, identical `0001_auth.sql` schema) with a shared `BETTER_AUTH_SECRET` so both workers can decrypt the shared `jwks` table while keeping distinct `iss`/`aud` claims per step URL. The settings KV namespace (`learn-mcp-step-14-settings`), queues (`learn-mcp-step-14-order-imports` and `-dlq`), and Workflow (`learn-mcp-step-14-sales-report`) are this step's own.

## Client support, checked 9–10 December 2026

- **Claude (web): works.** `generate_sales_report` ran the 12-month 2026 report (`122` orders, `1,650` units, `PKR 4,969,650`) and rendered the `TaskStatus` widget directly in chat (`Built, waiting for an admin's approval`). Ranges over 12 months (18 months and 24 months) stopped at the confirmation gate via the fallback flow (`confirm_large`) without starting unconfirmed runs, and admin approval published the 2026 report cleanly. Screenshots: `claude.png` to `claude-4.png`.
- **ChatGPT (custom MCP server): works via fallback tools + `TaskStatus` widget (verified 10 December 2026).** ChatGPT started the 2026 sales report and rendered the live `TaskStatus` widget directly in chat (`124` orders, `1,660` units, `PKR 5,043,650` — `chatgpt.png`), enforced the >12-month confirmation gate on an 18-month range without starting an unconfirmed run (`chatgpt-2.png`), and held the built 2026 report at `Awaiting approval` until explicit admin confirmation (`chatgpt-3.png`).

## Reflection

- What I learned: I learned how long-running reports can be exposed as MCP tasks with a live `TaskStatus` widget, while keeping a confirmation fallback when a client does not open an elicitation form.
- What was hard and how I got past it: Hitting the 10-database D1 free limit meant reusing Step 13's auth database with a shared `BETTER_AUTH_SECRET`, and confirming both Steps 13 and 14 stayed live and isolated.
- What I will learn next on my own: I want to learn how `tasks/get`, `tasks/update`, and `tasks/cancel` map onto the underlying Cloudflare Workflow instance.



