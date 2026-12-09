Live MCP URL: https://learn-mcp-step-11.muhammadusman-khan.workers.dev/mcp

# Step 11: Per-User State with Durable Objects

The step 10 server with a `UserState` Durable Object, one per person per company, holding a draft order and a write counter. **The URL above works only after the setup below. Nothing has been deployed or created yet.**

New tools: `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft`. Every write tool (old and new) allows 20 calls per person per minute.

## Decisions

- The object's name is `org:<orgId>:user:<userId>` from the verified token (`src/tenant/user-state.ts`). No tool takes an id.
- `/mcp` stays on the stateless `createMcpHandler`. The object holds application state, not an MCP session (the old `McpAgent` kept one object per session).
- The draft is shared by all of one person's chats and clients in that company.
- `add_to_draft` checks the customer and product in Neon. For a product already in the draft it sets the quantity, so a repeated call adds nothing.
- `submit_draft` is safe to retry: each draft has an id, saved as `orders.source_key` (migration 011, unique per company).
- While a submission is unconfirmed the draft cannot be edited. `clear_draft` then discards it and says to check `list_orders`.
- The limit is a sliding minute. Refused calls are not counted; calls refused for another reason (such as a member trying an admin tool) are. If the count cannot be read, nothing is written.
- An alarm deletes a draft left unchanged for 24 hours. Viewing does not count as a change. The runtime wakes an idle object to run the alarm.
- A removed member cannot reach their draft; it expires by the same alarm.

## Fixes carried from a review of earlier steps

- Removing a member also cancels their other pending invitations to that company.
- New accounts may not have `<`, `>` or `:` in the name, and `list_company_members` sends the list as quoted data.
- A company keeps at most 50 policy documents.

## Run and test

**Docker must be running** (the tests start a `pgvector/pgvector:pg18` container and remove it).

```powershell
npm install
npm run typecheck
npm test
```

`test/drafts.test.ts` covers drafts, the limit and the alarm; `test/tenancy/isolation.test.ts` covers the company with its own database.

## Deploy

**First check the Hyperdrive limit.** The free plan allows 10 configs per account and this step needs 2. Run `npx wrangler hyperdrive list`. If fewer than 2 places are free, delete the configs of steps that are already graded (their Workers then lose database access), or use the paid plan.

PowerShell, in this folder. This assumes the `step-10` Neon branches exist (see step 10's notes).

1. Neon branches, shared project and enterprise project:

```powershell
npx neonctl branches create --name step-11 --parent step-10 --project-id <shared project id>
npx neonctl branches create --name step-11 --parent step-10 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-11` branches' owner strings (direct, not pooled).
3. Apply the **new migration** `011_order_source_key.sql`, then make the passwords and resources:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-11-settings
npx wrangler d1 create learn-mcp-step-11-auth
```

4. Paste the four ids into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The new sign-in database has new company ids. In the Neon SQL editor, **on the `step-11` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy (the first deploy creates the Durable Object class; nothing to create by hand):

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-11-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env`, then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
```

Dashboard: **Workers & Pages > Durable Objects > learn-mcp-step-11_UserState** (metrics, and Data Studio to look inside one object by name).

## Try in Claude and ChatGPT

Connect the URL above as a new connector, signed in as A. In one chat, one message at a time:

1. "Start a draft order for Al-Noor Traders with 2 bags of Basmati Rice 25 kg. Don't record it yet."
2. "Add 1 White Sugar 50 kg to the draft."
3. "Show me the draft."
4. "Submit it."
5. "List the latest 3 orders." (one new order)

Rate limit, in a new message:

6. "Call add_to_draft 30 times, one call each, for Al-Noor Traders and Basmati Rice 25 kg, with quantity 1, then 2, up to 30. Don't skip or combine calls. When a call fails, show me the exact error and stop."
7. Then "Clear the draft." (after the time in the error)

If the client is so slow that fewer than 21 calls fit in a minute, the limit never triggers; the test with simultaneous calls proves it. Then signed in as B: "Show me the draft." must be empty.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing a draft built over several messages and submitted, plus the rate-limit error (add more files such as `claude-limit.png`). Crop out email addresses and ids.

Also needed: the tag `step-11-done` and the form entry.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs, and steps 6 to 10 had already used 9. So this step creates one config (`learn-mcp-step-11-shared`) and both database bindings in `wrangler.jsonc` point at it. No company in this step uses a dedicated database, so nothing is lost here, but a later step with an enterprise company would need a second config.

## Client support, checked 9 December 2026

- **Claude (web): works.** A draft order for Al-Noor Traders was built over several messages (2 Basmati Rice, then 1 White Sugar), shown back, submitted as NEW-00001 (PKR 23,000) and then listed with the latest orders. Screenshots: `claude.png` to `claude-3.png`.
- **ChatGPT: not working yet.** The same sign-in works, but ChatGPT says this connector's actions are not available in the chat. Steps 6 to 9 of the same server work in ChatGPT. I found one likely cause, a regex form (`p{Cc}`) in the playbook input rules that arrived in step 10, replaced it in steps 10 to 20 and redeployed, but ChatGPT still showed no tools. I do not have a confirmed cause, so there is no `chatgpt.png` for this step.

## Reflection

- What I learned: I learned that the server can keep a draft order for each user between messages, and only records it when I submit.
- What was hard and how I got past it: ChatGPT would not show the tools for this step, so I tested with Claude and recorded the problem.
- What I will learn next on my own: I want to learn how the draft is kept safely so one user cannot see another user's draft.
