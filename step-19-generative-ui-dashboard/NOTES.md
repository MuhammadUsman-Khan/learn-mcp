Live MCP URL: https://learn-mcp-step-19.muhammadusman-khan.workers.dev/mcp

# Step 19 notes

Deployed to Cloudflare Workers (`learn-mcp-step-19`). See [RELEASE.md](RELEASE.md) for staging/production setup details.

## Design

`show_dashboard` takes a title and one to six parts. The model chooses the parts and their filters. The server computes every figure and returns it to one screen, `ui://stockroom/dashboard-v1.html`, built from the library in `widgets/library/`.

- Approved parts only: `kpi`, `chart`, `table`, `forecast`, `draft`, `import_status`, `report`, `order_form`. The input is strict, so an unknown part or field (a figure, HTML, a company id) is refused, not ignored.
- "Last quarter" and the like are worked out by the server (calendar periods, UTC), not by the model.
- Each part reads the store that holds it: Neon (kpi, chart, table, forecast, import, report), the user's Durable Object (draft). The report part also asks the Workflow whether a running run has died.
- The company and user come from the token. Clicks in the order form go through `create_order`, with the same checks as a call by the model.
- The forecast is a straight line through up to six complete months, with at least three. It ignores seasons and says so.

## Ten intents

| The user asks | Tool | Skill | Widgets |
| - | - | - | - |
| How did we do last quarter? | `show_dashboard` | | KPI cards, chart |
| Show me last quarter's sales forecast | `show_dashboard` | | KPI cards, forecast |
| Run the monthly sales review | `show_dashboard`, then `get_company_playbook` | `monthly-sales-review`, `company-playbook` | KPI cards, two charts |
| This month so far against last month | `show_dashboard` | | KPI cards |
| This quarter's totals and the latest orders | `show_dashboard` | | KPI cards, table |
| My import and my draft order | `show_dashboard` | | import status, draft |
| Where is the report, and sales this year? | `show_dashboard` | | report, KPI cards |
| Chart our top products | `get_sales_summary` | | chart |
| List October's orders | `list_orders` | | table |
| I want to enter an order | `open_order_form` | | form |

## Generative UI or a fixed UI

This is the expectation from the design, to be checked against the runs in [evals/dashboard-manual.md](evals/dashboard-manual.md).

- Generative UI should help where the question decides the screen: a review, a comparison, "my import and my draft". No fixed menu has every combination.
- A fixed screen is better for a job done the same way many times, such as order entry or paging through orders. Those keep their own tools and screens.
- The cost: the same words can produce a different screen on another day or in another client, so it needs the eval set.

## Evaluation

- Automated choice of tool and parts: `npm run evals:dashboard` (needs a deployed server, a token and a Claude API key). Not run yet.
- By hand in each client: [evals/dashboard-manual.md](evals/dashboard-manual.md). Not run yet.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs, 10 D1 databases, and 5 cron triggers per account. Both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`, no new migration needed), and `DB` reuses step 13's auth D1 database (`learn-mcp-step-13-auth`, identical `0001_auth.sql` schema) with the shared `BETTER_AUTH_SECRET` while keeping distinct `iss`/`aud` claims per step URL and a distinct random `CONFIRMATION_KEY`. The settings KV namespace (`learn-mcp-step-19-settings`), all four queues (`learn-mcp-step-19-order-imports`, `-dlq`, `learn-mcp-step-19-events`, `-dlq`), the cron trigger (`*/5 * * * *`, 5th of 5 free crons), and the Workflow (`learn-mcp-step-19-sales-report`) are this step's own.

## Client support and verification, checked 10 December 2026

- **CI (GitHub Actions):** Passed (`step-19` run `48392637230` on commit `0285786`: `completed / success`) after fixing the workflow folder typo (`step-19-deploy-and-test` → `step-19-generative-ui-dashboard`).
- **Claude (web): works.** `show_dashboard` rendered three intent-driven dashboard combinations inside Claude: last quarter KPI cards + monthly bar chart (`claude.png`), linear sales forecast with seasonality note (`claude-2.png`), and this quarter KPI cards + latest orders table (`claude-3.png`, `claude-4.png`).
- **ChatGPT (custom MCP server): works (verified 10 December 2026).** `show_dashboard` rendered all three intent-driven dashboard combinations inside ChatGPT: last quarter KPI cards + monthly/product bar charts (`chatgpt.png`), 6-month linear sales forecast with seasonality note (`chatgpt-2.png`), and this quarter's KPI cards + newest orders table (`chatgpt-3.png`). Automated `evals:dashboard` (paid Claude API) has not been run.

## Reflection

- What I learned: I learned how a single `show_dashboard` tool can let the model pick approved UI parts (KPIs, charts, forecast, tables) while the server computes every number strictly from Neon.
- What was hard and how I got past it: The `step-19` GitHub Actions workflow kept failing until we inspected the failed job and fixed a copy-paste folder typo (`step-19-deploy-and-test` → `step-19-generative-ui-dashboard`).
- What I will learn next on my own: I want to learn how the server enforces strict Zod schemas so the model can never inject arbitrary HTML or fabricated numbers into the dashboard widget.



