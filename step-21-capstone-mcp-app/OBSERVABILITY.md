# Observability: where to look when something breaks

Everything is in the Cloudflare dashboard under **Workers & Pages** → `learn-mcp-step-21` (staging: `learn-mcp-step-21-staging`), plus `inventory.audit_log` in Neon.

## What is recorded

- **Structured tool log (`event: "tool_call"`):** emitted on every tool invocation with `org` (`org:<orgId>`), `userId`, `requestId`, `tool`, `outcome`, `errorType`, and `ms`. Never logs tool arguments, results, emails, Stripe keys, or bearer tokens.
- **Structured webhook log (`event: "stripe_webhook"`):** emitted on signed Stripe webhook deliveries with `org`, `type`, and `outcome` (`applied`, `duplicate`, `stale`, `ignored`, `error`).
- **Append-only audit table (`inventory.audit_log` in Neon):** stores `org_id`, `user_id`, `request_id`, `tool`, `outcome`, `duration_ms`, and `at` under forced RLS. Survives Worker log retention and cannot be updated or deleted by `stockroom_app`.
- **Distributed traces (`wrangler.jsonc` `observability.traces`):** Cloudflare's automatic spans (HTTP invocation, `fetch`, D1, KV, `UserState` DO, `CompanyUsage` DO) plus custom spans `tool <name>` and `db.transaction`.

`outcome` values: `ok`, `confirmation_asked`, `refused`, `rate_limited`, `error`.
`errorType` values: `null`, `tool_refused`, `rate_limit`, `database_unavailable`, or an SQLSTATE / error class name when a handler throws.

## Triage guide

| Question | Where to look |
| - | - |
| Is the server healthy right now? | **Metrics:** requests, error rate, CPU time, wall time |
| Which tool calls failed? | **Observability → Logs:** filter `event = tool_call` and `outcome = error` |
| What happened for one company or user? | Filter logs on `org = org:<id>` or `userId` |
| Trace one slow or failing call end to end | Search `requestId` and inspect the trace waterfall (`tool <name>` → `db.transaction` / DO / KV) |
| Why did a write say "database unavailable"? | Look for `database error:` with the same `requestId` and inspect the SQLSTATE code |
| Did a Stripe upgrade apply? | Filter logs on `event = stripe_webhook` and check `outcome` (`applied` vs `duplicate`/`stale`/`ignored`) |
| Who ran which tools last week? | Query `inventory.audit_log` in Neon with `set_config('app.tenant_id', '<orgId>', true)` |

For live tailing during debugging:

```bash
npx wrangler tail learn-mcp-step-21 --format json
```

## Limits

- Calls rejected before a tool handler runs (invalid JWT, missing `stock:write` scope, Zod input validation failure) have no `tool_call` log or `audit_log` row; check the HTTP invocation log status (`401`/`403`/`400`).
- Sampling is set to `head_sampling_rate: 1` (100%) in `wrangler.jsonc`; lower it if production traffic grows.
- No automatic alert rule is configured in Cloudflare by default; add a notification on Worker error rate before onboarding paying clients.
