Live MCP URL: https://learn-mcp-step-19.muhammadusman-khan.workers.dev/mcp

# Step 19 notes

Not deployed yet. The URL above works after the setup in [RELEASE.md](RELEASE.md).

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

## Reflection



