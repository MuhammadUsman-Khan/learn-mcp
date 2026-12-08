# Where to look when something breaks

All of it is in the Cloudflare dashboard, under **Workers & Pages**, `learn-mcp-step-19` (staging: `learn-mcp-step-19-staging`), or the audit table in Neon.

## What is recorded

- **One log object per tool call**: `event: "tool_call"`, `org`, `userId`, `requestId`, `tool`, `outcome`, `errorType`, `ms`. Never arguments, results, emails or tokens.
- **The same call in `audit_log`** (Neon), which outlives the log retention and can only be added to.
- **Traces**: Cloudflare's own spans (the request, `fetch`, D1, KV, Durable Objects) plus ours: `tool <name>`, `db.transaction` (Neon), `queue.send imports`, `queue.send events`, `workflow.create`, `workflow.sendEvent`, `workflow.terminate`.
- **Background work**: queue consumers, the outbox sweep and report runs log lines with the `requestId` of the call that started them.

`outcome` is `ok`, `confirmation_asked`, `refused` (a rule said no), `rate_limited` or `error`. `errorType` is a short code: `database_unavailable`, `tool_refused`, `rate_limit`, or an SQLSTATE or error class when a handler threw.

## Start here

| Question | Where |
| - | - |
| Is anything failing now? | **Metrics**: requests, errors, CPU time, wall time |
| Which calls failed? | **Observability** (logs): filter `event = tool_call` and `outcome = error` |
| What happened to one user or company? | Filter on `userId`, or `org = org:<id>` |
| What else did that request do? | Search the `requestId` |
| Why was it slow? | Open the invocation's **trace** and read the longest span. A long `db.transaction` points to the connection (Hyperdrive, or a sleeping Neon branch) before the query |
| "It said done but nothing was saved" | The `tool_call` outcome, then the `db.transaction` span and any `database error:` line (with its SQLSTATE) for the `requestId` |
| A report or import never finished | **Workflows** and **Queues** pages, including the dead-letter queues; then `report run` and `import message` lines |
| Who did what, last month? | `SELECT * FROM audit_log` as the company (row-level security applies) |

For live lines while you reproduce a problem: `npx wrangler tail learn-mcp-step-19 --format json`.

## What is not covered

- A call rejected before the tool runs (bad token, missing scope, arguments that fail the schema) has no `tool_call` line and no audit row. Look at the invocation log and its status.
- `tasks/*` and `events/*` methods are not tools, so they have no `tool_call` line. Their database and workflow spans are still traced.
- Cloudflare's automatic `fetch` spans and invocation logs record URLs. A customer's webhook URL can hold a secret, so limit who can open the dashboard.
- Sampling is 100 percent. Lower `head_sampling_rate` in `wrangler.jsonc` if volume or cost grows, and check the plan's retention.
- Nothing alerts you. Add a notification in the dashboard for error rate if you need one.
