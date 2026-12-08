Live MCP URL: https://learn-mcp-step-08.muhammadusman-khan.workers.dev/mcp

# Step 08: Search by meaning with pgvector

The step 7 server with three new tools. **The URL above works only after the setup below. Nothing has been deployed or created yet.**

| Tool | What it does |
| --- | --- |
| `search_sales_policy` | Up to three rules with document, line and similarity, or `abstained: true` |
| `find_products` | Products by meaning from their descriptions, or `abstained: true` |
| `add_policy_document` | Admin only. One passage per numbered rule. Replacing needs `confirm: true` |

Passages are in `policy_passages` and product vectors in `products.description_embedding`, in the same databases as step 7, under forced row-level security. Embeddings are `@cf/baai/bge-m3`, 1,024 numbers.

## Retrieval results

| Run | Threshold (policy / product) | Found in top three | Correct abstentions |
| --- | --- | --- | --- |
| Test embedder (CI) | 0.2 / 0.15 | 9/10 | 2/2 |
| bge-m3 (real) | 0.5 / 0.45, **starting values, not measured** | not run yet | not run yet |

The test embedder matches words, not meaning. CI with it catches broken splitting, line numbers, SQL, tenancy and threshold logic. It says nothing about the real model's quality or the real threshold.

**To finish:** run `npm run eval:retrieval` with `embed.env` filled in. It prints the lowest score of a right rule and the highest off-topic score. Put the policy threshold between them in `src/search/store.ts`, record the numbers above and in `evals/baseline.json` (`"bge-m3"`). Two off-topic questions are a thin basis: try a near miss too, such as "Is there a discount for charities?". The product threshold has no question set, so check it by asking in the client.

**Search by words (hybrid):** not added. The sample products have no codes or SKUs, and no real-model run shows a need.

## Index and cost

At sample size (29 passages) `EXPLAIN` shows a sequential scan, which is exact and took about 0.5 ms locally. Migration 009 adds an HNSW index; searches set `hnsw.iterative_scan = strict_order`, because row-level security filters after the index.

Estimate, by arithmetic: a vector is about 4 KB, so 1,000 passages are about 5 MB, or 10 MB with the index. At about 40 tokens a rule, embedding 1,000 passages is about 43 neurons of the free 10,000 a day (bge-m3 is 1,075 neurons per million tokens).

## Run and test

The tests need Postgres with pgvector, so **Docker must be running**. They start a `pgvector/pgvector:pg18` container and remove it. (`TEST_PG_URL` points them at your own throwaway server instead, as CI does.)

```powershell
npm install
npm run typecheck
npm test                      # normal run, then with row-level security bypassed
$env:EMBEDDER="test"; npm run eval:retrieval; Remove-Item Env:EMBEDDER
```

## Deploy

PowerShell, in this folder. Check flags with `--help` if a command is refused.

1. Neon branches (shared project from `step-07`; enterprise project from its default branch):

```powershell
npx neonctl branches create --name step-08 --parent step-07 --project-id <shared project id>
npx neonctl branches create --name step-08 --project-id <enterprise project id>
```

2. Copy `.env.neon.example` to `.env.neon` and `.env.neon.ent1` with the two `step-08` branches' owner strings (direct, not pooled).
3. Migrate, then make the passwords and Hyperdrive configs:

```powershell
npm run db:migrate:all
npm run db:app-password
npx wrangler login
npm run db:hyperdrive
npx wrangler kv namespace create learn-mcp-step-08-settings
npx wrangler d1 create learn-mcp-step-08-auth
```

4. Paste the four ids into `wrangler.jsonc`. Check `npx wrangler hyperdrive get <id>` shows caching disabled.
5. The branches carry step 7's registry row for the old enterprise company, and the new sign-in database has new company ids. In the Neon SQL editor, **on the `step-08` branch of the shared project only**: `DELETE FROM public.tenants WHERE tier = 'enterprise';`
6. Deploy:

```powershell
npm run db:migrate
npm run deploy
node -e "process.stdout.write(require('crypto').randomBytes(32).toString('base64'))" | npx wrangler secret put BETTER_AUTH_SECRET
```

7. On `/company`, create account A with a company (shared) and account B with a company (enterprise). List ids:

```powershell
npx wrangler d1 execute learn-mcp-step-08-auth --remote --command "SELECT o.id, o.name, u.email FROM member m JOIN organization o ON o.id = m.organizationId JOIN user u ON u.id = m.userId"
```

8. Copy `embed.env.example` to `embed.env` (a Workers AI token and your account id). Then:

```powershell
npm run tenant:set -- <B id> HYPERDRIVE_ENT1
npm run db:neon:seed -- <A id>
npm run db:neon:seed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run embed -- <A id> --from demo-karachi
npm run embed -- <B id> --from demo-lahore --file .env.neon.ent1
npm run eval:retrieval
```

If you change a threshold, deploy again.

## Try in Claude and ChatGPT

A has the Karachi (grocery) data, B the Lahore (stationery) data. Use a new chat for each.

1. Both: "What's the biggest discount I'm allowed to give on an order?" A: 10 percent, `discounts.md:3`. B: 15 percent, `discounts.md:3`.
2. A: "A shopkeeper already opened the ghee tin. Can he send it back?" (`returns.md:4`)
3. Both: "What is our policy on paid leave for staff?" It must say the policies don't cover it.
4. A: "Do we sell something for making morning chai?" B: "Do we have anything to hold loose sheets together?"
5. As admin: "Add a policy document delivery.md with one rule: Orders placed before noon are delivered the next working day." Then ask when an order is delivered.
6. As a member of A: the same request is refused with 403.

## Screenshots

`claude.png` and `chatgpt.png` in this folder, each showing a cited policy answer (with document and line) and an abstention. Better: the same discount question answered differently for A and B. Crop out email addresses and ids. Add more files if needed.

Also needed for the checklist: a green `step-08` run under Actions in your fork, the project defence video link here (step 8 ends a milestone), and the tag `step-08-done`.

## Reflection

- What I learned: I learned that the server can search company documents by meaning, show where the answer came from, and say when it doesn't know.
- What was hard and how I got past it: ChatGPT first gave the Karachi answer when I expected Lahore, so I reconnected it from the private window and chose the right company.
- What I will learn next on my own: I want to learn how a sentence is turned into numbers for searching.
