Live MCP URL: https://learn-mcp-step-15.muhammadusman-khan.workers.dev/mcp

# Step 15: Events

Project defence video: https://youtu.be/8QoxV28i70o

The step 14 server with two events (`order.created`, `sales.threshold_reached`) and the `list_recent_events` fallback tool.

## Client support

From the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) on 8 December 2026: ChatGPT is listed for **webhook** delivery only, and no Events support is listed for Claude. Check it again before you submit. Clients without Events use `list_recent_events`.

## How it works

SDK 2.4.0 has no Events support, so `src/events/` follows the [specification](https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx) itself: `events/list`, `events/poll`, `events/subscribe`, `events/unsubscribe`. Push (`events/stream`) is not built.

| Event | Payload | Who may receive it |
| --- | --- | --- |
| `order.created` | order number, customer name, total, currency | any member |
| `sales.threshold_reached` | month, total, threshold, currency | company admins |

1. The order and its event are written to `event_outbox` (Neon, row-level security) **in one transaction**. A rolled-back order leaves no event.
2. After the commit the event ID goes to the queue. If that send fails, the row stays, and the next order or a 5-minute cron (running as `service:outbox-sweep`) sends it.
3. The consumer finds the current members who subscribed, then one message per subscription.
4. Right before sending, it reads membership and role again. Removed or demoted: the subscription is deleted, a `terminated` notice with no company data is sent, and nothing else.
5. Each subscription remembers what it has had, so a repeated queue message sends nothing. Retries keep the same `webhook-id` (about 14 minutes, then the dead-letter queue; `410` and `413` are not retried).

The threshold is `sales_threshold` in the company settings (0 is off), checked against the month of each saved order, and fires once per month and threshold value. A bulk import of old months can therefore fire for those months.

### Where subscriptions live: the trade-off

Each person's `UserState` Durable Object holds their subscriptions and the last threshold sent to each. The name comes from the verified company and user, so nobody can reach another's. The cost: for each event the consumer asks every current member's object. One object per company would fan out from one place, but would hold every member's secrets, and removal would need cleaning up there. For small companies per user is simpler. For thousands of members, choose per company.

### Webhook safety

https only, standard port, a host name (no IP literals or local names), every DNS answer public, redirects not followed, 5-second limit, checked at subscribe **and** every delivery, and the endpoint must echo a challenge. Deliveries are signed (Standard Webhooks). **Gap:** a Worker cannot pin its connection to the checked address (the specification asks for that against DNS rebinding); `global_fetch_strictly_public` is the second guard.

### Where this differs from the documents

- `webhook-id` is a random ID per subscription and event, as the specification requires. ChatGPT's [events page](https://developers.openai.com/plugins/build/mcp-events) says it should equal `eventId`.
- A failed endpoint check answers `-32027` (specification). ChatGPT's page says `-32015`.
- Both `capabilities.extensions["io.modelcontextprotocol/events"]` (specification) and `capabilities.events` (ChatGPT's page) are declared.
- Webhook deliveries carry `cursor: null`: only poll replays. The `Mcp-Name` header is not enforced by this code.
- Disconnecting the app does not remove subscriptions: they expire (1 hour by default, at most 24).

## Example flow: from an event to a task or a screen

1. An admin sets a threshold, and an order crosses it.
2. The client receives `sales.threshold_reached` (or the user asks "Anything new?").
3. The model offers `get_sales_summary` (the sales chart widget) or `generate_sales_report` (the step 14 task).
4. The user agrees, and only then does it run. Receiving an event authorizes nothing.

## Run and test

**Docker must be running.**

```powershell
npm install
npm run typecheck
npm test
```

`test/events.test.ts` is the webhook test subscriber: signature, duplicates, retries, cross-company access, removal, demotion, the threshold, the outbox and the SSRF guard.

## Deploy

**First check the free limits:** 2 Hyperdrive configs (10 per account), 1 D1 database (10), 1 Neon branch per project (10), 1 cron trigger (5 per account), 4 queues.

1. Neon branches (assumes the `step-14` branches exist):

```powershell
npx neonctl branches create --name step-15 --parent step-14 --project-id <shared project id>
npx neonctl branches create --name step-15 --parent step-14 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-15` branches' owner strings (direct, not pooled).
3. Apply `015_event_outbox.sql` and make the resources:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-15-settings
npx wrangler d1 create learn-mcp-step-15-auth
npx wrangler queues create learn-mcp-step-15-order-imports
npx wrangler queues create learn-mcp-step-15-order-imports-dlq
npx wrangler queues create learn-mcp-step-15-events
npx wrangler queues create learn-mcp-step-15-events-dlq
```

4. Paste the four IDs (two Hyperdrive, KV, D1) into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. In the Neon SQL editor, **on the `step-15` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy:

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List IDs:

```powershell
npx wrangler d1 execute learn-mcp-step-15-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env`, then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
```

## Trigger each event and confirm it arrived

Connect the URL above in Claude and in ChatGPT, signed in as A. One message at a time.

1. "Set our sales threshold to 1000." Confirm when asked.
2. "Show me three customers and three products."
3. "Record an order for the first customer: 5 of the first product." Confirm.
4. "Anything new? List the recent events." Expect `order.created` and `sales.threshold_reached`. If this month had already passed the threshold, the next order still raises it, once.
5. "Record the same order again, then list the recent events." Expect a second `order.created` and no second threshold event.
6. "Show me this month's sales as a chart."
7. Signed in as B: "List the recent events." None of A's.

**ChatGPT webhook delivery:** in a ChatGPT surface that supports MCP Events (see its [events page](https://developers.openai.com/plugins/build/mcp-events)), ask "Tell me when we record a new order." Then record an order from Claude. Watch `npx wrangler tail` for `delivered`.

## Screenshots

- `claude.png`: step 4's answer showing both events (Claude has no Events support, so keep the client support note above).
- `chatgpt.png`: an event delivered to ChatGPT if your account can subscribe, otherwise the `list_recent_events` answer with the same note.
- Crop out email addresses and IDs.

Project defence video: https://youtu.be/8QoxV28i70o (tagged as `step-15-done`).

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs and 10 D1 databases, and all 10 of each were already in use after step 13. As in step 14, both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) with the purely additive migration `015_event_outbox.sql` applied to step 11's shared Neon branch, and `DB` reuses step 13's auth D1 database (`learn-mcp-step-13-auth`, identical `0001_auth.sql` schema) with the shared `BETTER_AUTH_SECRET` while keeping distinct `iss`/`aud` claims per step URL. The settings KV namespace (`learn-mcp-step-15-settings`), all four queues (`learn-mcp-step-15-order-imports`, `-dlq`, `learn-mcp-step-15-events`, `-dlq`), the cron trigger (`*/5 * * * *`), and the Workflow (`learn-mcp-step-15-sales-report`) are this step's own.

## Client support, checked 10 December 2026

- **Claude (web): works via fallback.** Claude web does not support native MCP event subscriptions yet, so events were verified via `list_recent_events`. After setting `sales_threshold` to `1000 PKR` and recording `NEW-00001` (`37,000 PKR`), both `order.created` and `sales.threshold_reached` appeared; recording a second identical order (`NEW-00002`) emitted a second `order.created` with no duplicate `sales.threshold_reached`, and `get_sales_summary` charted December's `74,000 PKR` across both orders. Screenshots: `claude.png` to `claude-4.png`.
- **ChatGPT (custom MCP server): works via fallback + widget (verified 10 December 2026).** `list_recent_events` returned all 3 events (`NEW-00002`, single deduplicated `sales.threshold_reached`, and `NEW-00001` — `chatgpt.png`), and `get_sales_summary` rendered the `Revenue by month (PKR)` MCP App widget (`74,000 PKR` from 2 orders, 10 units — `chatgpt-2.png`).

## Reflection

- What I learned: I learned how writing events into an outbox table in the same database transaction as an order guarantees no lost events and uses a unique dedupe key so a threshold event fires only once per month and threshold.
- What was hard and how I got past it: Claude web does not support native MCP event subscriptions yet, so I verified the events through the `list_recent_events` fallback tool and checked deduplication by placing a second identical order.
- What I will learn next on my own: I want to learn how the 5-minute outbox-sweep cron and Standard Webhooks signing work when a client subscribes with a webhook URL.



