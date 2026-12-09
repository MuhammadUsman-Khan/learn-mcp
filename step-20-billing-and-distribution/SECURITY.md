# Security of the Stockroom MCP server (step 16)

## Threat model

**Assets.** Each company's orders, customers, prices, policies, playbook, settings and reports; its member list and roles; sign-in data and tokens; the server's secrets; the paid resources behind it (Neon, Workers AI, Queues, Workflows).

**Attackers.** A stranger on the internet; a signed-in user of another company; a member who wants admin powers; a removed or demoted person with a job still running; an outsider who gets text into a record (a CSV, a name, a document); a malicious client, widget or webhook endpoint.

**Entry points.** `/mcp` (tools, resources, skills, tasks, events), the OAuth and sign-up endpoints, the web pages, queue consumers, the report Workflow, Durable Objects, the cron sweep, and outbound webhooks.

## Risks, ranked, with fix and proof

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| 1 | One company reads or changes another's data (guessed IDs, injected company names, shared caches) | No tool takes a company or user ID; the company comes from the token; `org_id` filters plus forced row-level security; names start with `org:<orgId>`; caller-dependent results are private | `test/tenancy/*`, `test/rls.test.ts`, `test/matrix.test.ts`, `npm run test:queries` |
| 2 | Injected text in records makes the model change something | Stored text is marked as untrusted in tool results and escaped on screens; destructive and access-granting tools need the user's confirmation | `security.test.ts` "text that outsiders wrote" |
| 3 | A confirmation is forged, changed, replayed, expired or used by someone else | HMAC-sealed state bound to company, user, tool and arguments, 5 minutes, single use | `security.test.ts` "confirmation by elicitation" |
| 4 | A token for another server, from another issuer, expired or altered is accepted | `requireMcpAuth` checks signature, issuer, audience (`<origin>/mcp` only) and expiry | `test/auth.test.ts`, `security.test.ts` "scopes and tokens" |
| 5 | A removed or demoted person's access or job keeps working | Membership and role read on every request and again before each background write | `test/tenancy/membership.test.ts`, `imports`, `reports`, `tasks` and `events` tests |
| 6 | A tool does more than the caller was granted | `sales` to read, `sales:write` to change (HTTP 403 `insufficient_scope`); admin role checked inside the tool | `security.test.ts` "scopes and tokens"; `sales.test.ts`, `reports.test.ts` |
| 7 | Oversized or malformed input | Zod limits on every input | `security.test.ts` "input limits"; `orders`, `skills`, `search`, `imports` tests |
| 8 | Webhook URL used to reach private hosts (SSRF) | https only, public addresses checked at subscribe and delivery, no redirects | `test/events.test.ts`, `test/cimd.test.ts` |
| 9 | Abuse that runs up costs | Per person: 20 writes and 300 reads a minute; Better Auth rate limits on sign-in | `drafts.test.ts` (writes), `security.test.ts` (reads) |
| 10 | Secrets or personal data in logs or replies; no record of who did what | Logs hold codes and IDs only; `audit_log` holds user, tool, time and outcome, never arguments; rows cannot be changed by the server | `security.test.ts` "limits, secrets and the audit log" |

## Scopes: what `requireScopes` checks and what it does not

`requireScopes` (SDK v2) looks only at the scopes in the verified token, before the handler runs. It knows nothing about the company or the role. The role check (`isAdmin`, read from the `member` table for this request) and row-level security stay ours. The custom methods (`tasks/update`, `tasks/cancel`, `events/subscribe`) are not tools, so they check `sales:write` themselves (`src/scopes.ts`).

## Confirmations

Confirmed: `update_company_settings`, `update_company_playbook`, `remove_member`, `invite_member`, `clear_draft` (when there is a draft), `add_policy_document` (when it replaces one), `approve_report`, `bulk_import_orders`.

The seal (`createRequestStateCodec`) binds only what `binding()` in `src/confirm.ts` returns: `[orgId, userId, tool, arguments]`. The codec adds the expiry. The payload is a random ID, which the person's Durable Object marks used. It is signed, not encrypted, so it holds no secrets.

## No token passthrough

The gate hands tools an empty `token`. Calls to Neon (Hyperdrive), Workers AI (binding) and webhooks (signed with the subscriber's own secret) never carry the user's token.

## Background work

Imports, reports, task answers and event deliveries act for a person and re-read membership and role before each action. The outbox sweep has no person behind it: it runs as `service:outbox-sweep`, only reads unsent events and marks them sent, and says so in its log.

## Accepted risks

- **Two-call fallback.** Without elicitation, the server cannot know the user really agreed: a model steered by injected text could send the token back itself. The client's own tool approval prompt is then the guard. Keep write tools on "ask every time".
- **Additive writes are not confirmed.** `create_order`, `submit_draft`, `add_to_draft` and report starts only add records. A steered model could add a wrong order; it is attributed, rate limited and audited, and there is no tool to delete it.
- **Task approval** of a large report (`tasks/update`) is the form step 14 built; its answer is not sealed. The task must belong to the caller.
- **Tools only in the audit log.** Resources, custom methods, requests rejected by schema or scope, and web page actions are not in `audit_log`. If the audit insert fails, the call still happens and only the log line remains.
- **No Origin allowlist** on `/mcp`: access needs a bearer token, which a browser does not send by itself.
- **DNS rebinding** between the webhook address check and the fetch; `global_fetch_strictly_public` is the second guard.

## Secrets and rotation

| Secret | Where | Rotate |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | `wrangler secret put` | Put a new value. Sessions end and the stored signing key can no longer be read: clear it (`DELETE FROM jwks` on the step's D1 database) and everyone signs in again |
| `CONFIRMATION_KEY` | `wrangler secret put` | Put a new value. Only pending confirmations (5 minutes) fail |
| `stockroom_app` password | inside each Hyperdrive config | `npm run db:app-password`, then `npm run db:hyperdrive` |
| Neon owner connection string | git-ignored `.env.neon*` | Reset the password in the Neon console and update the file |
| Workers AI token | git-ignored `embed.env` | Roll it in the Cloudflare dashboard |
| Webhook secrets | given by each subscriber | The subscriber subscribes again with a new one; both work for 10 minutes |

A secret that reached git is compromised: rotate it at once.

## Reading the audit log

Run in the Neon SQL editor on the step's branch (as the owner, set the company first):

```sql
BEGIN;
SELECT set_config('app.tenant_id', '<orgId>', true);
SELECT at, user_id, tool, outcome FROM audit_log ORDER BY at DESC LIMIT 50;
COMMIT;
```
