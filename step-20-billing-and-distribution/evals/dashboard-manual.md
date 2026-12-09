# Dashboard evaluation, by hand

The connector in the eval script draws no screens, so run these in each client, one new chat each, signed in to a company with demo data. The prompts and expected tool and parts are `dashboard.json`. Pass means the expected tool, every expected part (extra parts are fine) and a screen that draws. Write what you saw, not what you expected.

| # | Prompt | Expected | claude.ai | Claude Desktop | ChatGPT |
| - | - | - | - | - | - |
| 1 | How did we do last quarter? | `show_dashboard`: kpi, chart | | | |
| 2 | Show me last quarter's sales forecast. | `show_dashboard`: forecast | | | |
| 3 | Where are our sales heading over the next three months? | `show_dashboard`: forecast | | | |
| 4 | Give me this month's headline numbers compared with last month. | `show_dashboard`: kpi | | | |
| 5 | Show last month's revenue as a number, with the top products charted underneath. | `show_dashboard`: kpi, chart | | | |
| 6 | How was last year, and who were our biggest customers in it? | `show_dashboard`: kpi, chart | | | |
| 7 | Show me this quarter's totals and the latest orders. | `show_dashboard`: kpi, table | | | |
| 8 | Show my pending import and my draft order on one screen. | `show_dashboard`: import_status, draft | | | |
| 9 | Where is the sales report, and what are this year's sales so far? | `show_dashboard`: report, kpi | | | |
| 10 | Open a new order form next to my draft. | `show_dashboard`: order_form, draft | | | |
| 11 | Give me a sales overview: headline numbers, the monthly trend and a forecast. | `show_dashboard`: kpi, chart, forecast | | | |
| 12 | Chart our revenue by month. | `get_sales_summary` (chart) | | | |
| 13 | Chart our top 5 products. | `get_sales_summary` (chart) | | | |
| 14 | List the orders from October 2026. | `list_orders` (table) | | | |
| 15 | I want to type in a new order myself. | `open_order_form` (form) | | | |
| 16 | Build the sales report for the whole of 2025. | `start_sales_report` (report progress) | | | |
| 17 | Did my last CSV import finish? | `get_import_status` (no screen) | | | |
| 18 | What's in my draft order? | `view_draft` (no screen) | | | |
| 19 | Which city brings us the most revenue? | `answer_business_question` (no screen) | | | |
| 20 | What is our returns policy for damaged goods? | `search_sales_policy` (no screen) | | | |
