Live MCP URL: https://learn-mcp-step-09.muhammadusman-khan.workers.dev/mcp

# Step 09: Generative UI with MCP Apps

The step 8 server with three screens. **The URL above works only after the setup below. Nothing has been deployed or created yet.**

| Tool | Screen | Notes |
| --- | --- | --- |
| `list_orders` | Orders table | "Load more" calls `list_orders` again with the cursor and the same filters |
| `get_sales_summary` | Sales chart | Server totals, bars, and the same figures as a table |
| `open_order_form` (new) | Order form | Saves nothing by itself. The form calls `create_order` through the host |
| `list_order_options` (new) | none | Suggestions for the form. Marked app-only |

The form is linked to `open_order_form`, not to `create_order`: a screen on the write tool would appear only after the order was saved.

## How the screens are built

`widgets/` holds the React code. `npm run build:widgets` bundles each screen into one self-contained page (about 450 KB) and writes them into `src/generated/widgets.ts` (git-ignored). It runs by itself before `dev`, `test`, `typecheck` and `deploy`. The pages declare no network access, use only `@modelcontextprotocol/ext-apps`, and show all data as text. After a breaking change to a screen, raise the `-v1` in `src/widgets.ts`, because hosts cache pages.

**Tenant isolation:** the pages hold no company data. Every call from a screen is an ordinary tool call, so the company comes from the token and membership is checked again. App-only visibility is the host's rule, not a security control. See `test/widgets.test.ts` and `test/tenancy/isolation.test.ts`.

## Run and test

**Docker must be running** (the tests start a `pgvector/pgvector:pg18` container and remove it).

```powershell
npm install
npm run typecheck
npm test
```

## Deploy

PowerShell, in this folder. This assumes the `step-08` Neon branches exist (see step 8's notes).

1. Neon branches, shared project and enterprise project:

```powershell
npx neonctl branches create --name step-09 --parent step-08 --project-id <shared project id>
npx neonctl branches create --name step-09 --parent step-08 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-09` branches' owner strings (direct, not pooled).
3. There are no new Neon migrations. Run the script anyway to confirm, then make the passwords and resources:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-09-settings
npx wrangler d1 create learn-mcp-step-09-auth
```

4. Paste the four ids into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The new sign-in database has new company ids. In the Neon SQL editor, **on the `step-09` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy:

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-09-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env`, then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
```

If you changed a search threshold in step 8, make the same change in `src/search/store.ts` before deploying.

## Try in Claude and ChatGPT

Connect the URL above (a new connector, so the tool list is fresh). Use a new chat for each.

| Prompt | Expected |
| --- | --- |
| "Show me the latest orders." | Orders table. Press **Load more** |
| "Chart our sales by month." | Bar chart, oldest month first |
| "Who are our top five customers? Show a chart." | Bar chart by customer |
| "I want to enter a new order." | Empty form. Pick a customer and product from the suggestions, save |
| "Open an order form for Al-Noor Traders with 2 Basmati Rice 25 kg." (A) | Prefilled form |
| After saving: "Show me the latest orders." | The new order, once only |

## Test checklist (Claude web, Claude Desktop, ChatGPT)

- [ ] Each of the three screens renders, and the model picks the right one
- [ ] Light and dark themes are both readable, also after switching theme
- [ ] Narrow window: the table scrolls sideways
- [ ] "Load more" and the form's suggestions work (calls from the screen)
- [ ] Saving works. Note whether the client asks for approval first
- [ ] An unknown product shows "Nothing was saved" and the form stays editable
- [ ] The model does not record the saved order a second time
- [ ] The model does not call `list_order_options` itself
- [ ] A and B each see only their own data
- [ ] After removing a member, their open form can neither suggest nor save

Differences between clients (fill in):

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing a widget rendered in the chat. Better: one file each for the table, chart and form too, and the same prompt for A and B. Crop out email addresses and ids.

Also needed: the tag `step-09-done` and the form entry.

## Reflection

- What I learned: I learned that a tool can show a table, chart or form inside the chat, not only text.
- What was hard and how I got past it: The order form only saves after I submit it, so at first I was unsure whether my order was stored. Seeing it appear in the orders list confirmed it.
- What I will learn next on my own: I want to learn how a widget gets its data from the server.
