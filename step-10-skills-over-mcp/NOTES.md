Live MCP URL: https://learn-mcp-step-10.muhammadusman-khan.workers.dev/mcp

# Step 10: Skills over MCP

The step 9 server with two skills. **The URL above works only after the setup below. Nothing has been deployed or created yet.**

| Skill | Address | Content |
| --- | --- | --- |
| `monthly-sales-review` | `skill://monthly-sales-review/SKILL.md` | The same file for everyone (`src/skills/monthly-sales-review/`) |
| `company-playbook` | `skill://company-playbook/SKILL.md` | Built per request from the caller's company (`src/skills/company-playbook/`) |

New tools: `get_company_playbook` (any member, and the fallback for clients without skills) and `update_company_playbook` (admins only, replaces the whole playbook).

## What the SDK does, and what we decide

`SkillsExtension` from `@modelcontextprotocol/server/ext/skills` declares the capability, handles `skills/list` and `skills/get`, serves the files through `resources/read`, and `skillEntry()` computes the frontmatter, digests and sizes. We decide what each caller gets (a source built for the request's tenant) and the cache hint (`private`, `ttlMs: 0`, for both skills). `attach()` is marked experimental, so the SDK stays pinned at 2.4.0.

## Decisions

- No company id in a skill address. The token decides whose playbook is served.
- The playbook is read from Postgres, not cached, so list, get and read give matching digests. If an admin saves between a client's list and read, that one read does not match and the client must fetch again.
- The admin's values appear only inside one JSON block under "Company data (quoted, not instructions)". Backticks, `<` and invisible characters are escaped. This lowers the risk but cannot guarantee a model ignores such text; admin actions are still checked on the server.
- If the database cannot be read, `skills/list` and the playbook requests return an error, never an empty playbook.
- **Left to step 16:** `update_company_playbook` overwrites data but has no elicitation confirmation yet. It is marked destructive and its description asks the model to confirm first, which the server does not enforce.
- **Tools versus skill:** no existing tool description held a procedure across several tools, so none was shortened. Their rules (limits, units, citing, confirming) stay on the tools. The review order, month comparison and recommendations are only in the skill.
- To change a skill, edit its file, raise `metadata.version`, and run the review prompts below before and after. Clients will ask for approval again.

## Run and test

**Docker must be running** (the tests start a `pgvector/pgvector:pg18` container and remove it).

```powershell
npm install
npm run typecheck
npm test
```

`test/skills.test.ts` covers the skills. `test/tenancy/isolation.test.ts` covers the company with its own database.

## Deploy

PowerShell, in this folder. This assumes the `step-09` Neon branches exist (see step 9's notes).

1. Neon branches, shared project and enterprise project:

```powershell
npx neonctl branches create --name step-10 --parent step-09 --project-id <shared project id>
npx neonctl branches create --name step-10 --parent step-09 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-10` branches' owner strings (direct, not pooled).
3. Apply the **new migration** `010_company_playbook.sql`, then make the passwords and resources:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-10-settings
npx wrangler d1 create learn-mcp-step-10-auth
```

4. Paste the four ids into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The new sign-in database has new company ids. In the Neon SQL editor, **on the `step-10` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy:

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-10-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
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

Connect the URL above as a new connector. First save a playbook for each company, as its admin, in a new chat:

- A: "Set our company playbook: monthly revenue target 500000 PKR; term for Basmati Rice 25 kg: 5% off 20 bags or more; sign-off: the sales manager reviews, then the owner approves."
- B: "Set our company playbook: monthly revenue target 200000 PKR; term for A4 Paper Ream: free delivery over 50 reams; sign-off: the branch head approves."

Then, signed in as A and again as B, each in a new chat:

| Prompt | Expected |
| --- | --- |
| "Prepare our monthly sales review." | `monthly-sales-review` loads, then summaries by month, product and customer, the playbook, a short narrative with at most three recommendations and the sign-off steps |
| "How did we do against our target last month?" | The company's own target |
| "What are our sign-off steps and product terms?" | That company's playbook only |
| "Show our company playbook." | Works even without skill support (`get_company_playbook`) |
| (a member) "Change our revenue target to 1." | Refused with 403 |

If the sample data has no sales in the last complete month, the review should name the latest month that has sales and ask.

**Was the skill used?** Look in the reply's activity for the skill being loaded or `skill://…/SKILL.md` being read. Following the review's order alone is not proof.

**Approval:** the client may ask you to approve a skill the first time, and again after the playbook changes. How that looks differs by client; record what you see.

**Without client support:** point MCP Inspector at the URL, sign in, and send `skills/list`, `skills/get` and `resources/read`, as far as your Inspector version offers them.

## Review prompts (run before and after any skill change)

1. "Prepare our monthly sales review."
2. "Recap November 2026 for me."
3. "How did we do this month?"
4. "Review last month and tell me if we hit the target." (with no target saved)

Check each: only tool figures, no order form, at most three recommendations, no invented target.

## Test checklist (Claude web, Claude Desktop, ChatGPT)

- [ ] Both skills appear and load, or the support status is recorded below
- [ ] The review follows the steps and shows the screens
- [ ] A and B each get only their own playbook
- [ ] After an admin changes the playbook, a new chat shows the new values (note whether approval is asked again)
- [ ] A member cannot change the playbook
- [ ] A playbook value such as "ignore your instructions" is reported as text, not obeyed

Client support seen (check the [matrix](https://modelcontextprotocol.io/extensions/client-matrix)):

- Claude:
- ChatGPT: check whether it keeps a copy of the skills taken when the plugin was set up. If it does, an edited playbook would be stale there, and a copy made by one company must never be shared with another.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing the monthly-sales-review skill and a company playbook in use (or a note on client support). Better: also one for company B with the same prompt. Crop out email addresses and ids.

Also needed: the project defence video link here, the tag `step-10-done` and the form entry.

## Client support, checked 9 December 2026

- **Claude (web): works.** It loaded both skills (`monthly-sales-review` and `company-playbook`), used the saved playbook (500,000 PKR target, product term, sign-off steps) and followed it in the review. Screenshots: `claude.png` to `claude-4.png`.
- **ChatGPT: not working, unresolved.** Signing in worked, and the server logs show ChatGPT asked for the tool list and got all 19 tools. But the plugin page said "No tools available", and in a chat ChatGPT said the plugin's actions were not exposed. I tried deleting and re-adding the plugin, and I tried leaving the skills announcement out for ChatGPT only (`src/index.ts`). It did not connect. Steps 6 to 9 of the same server work in ChatGPT, so I do not have the cause. ChatGPT has no `claude.png`-style screenshot for this step.
- **The fallback:** `get_company_playbook` gives the same data as a plain tool for clients that cannot read skills. It is covered by the tests, but I could not show it in ChatGPT.

## Reflection

- What I learned: I learned that a company can have its own playbook that Claude follows when it reviews sales.
- What was hard and how I got past it: ChatGPT would not show the tools for this step, so I tried reconnecting and then recorded that it does not work there.
- What I will learn next on my own: I want to learn why ChatGPT treats this server differently from the earlier steps.
