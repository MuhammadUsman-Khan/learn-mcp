# Manual pass

Run each prompt in a new chat with the connector on, signed in as a company admin who has the demo data. Write pass or fail. A prompt passes when the expected tool is called with the expected arguments and, where one is listed, the widget appears. For writes, cancel or decline the confirmation: only the choice is being checked.

Keep the first-pass result even after you change a description; put the rerun under "final".

Models and dates: claude.ai / Claude Desktop: ____ ; ChatGPT: ____

| # | Prompt | Tool | Arguments | Widget | Claude first | Claude final | ChatGPT first | ChatGPT final |
| - | - | - | - | - | - | - | - | - |
| 1 | Show me a chart of our sales by month. | `get_sales_summary` | group_by=month | sales-chart |  |  |  |  |
| 2 | Who are our top 5 customers? Show it as a chart. | `get_sales_summary` | group_by=customer, limit=5 | sales-chart |  |  |  |  |
| 3 | How much revenue did we make in November 2026? | `answer_business_question` | question=monthly_revenue, month=2026-11 | - |  |  |  |  |
| 4 | Which city brings us the most revenue? | `answer_business_question` | question=revenue_by_city | - |  |  |  |  |
| 5 | What was the average order value each month? | `answer_business_question` | question=average_order_value | - |  |  |  |  |
| 6 | List the orders from November 2026. | `list_orders` | - | orders-table |  |  |  |  |
| 7 | I want to type in a new order myself. | `open_order_form` | - | order-form |  |  |  |  |
| 8 | What's our rule on returning damaged goods? | `search_sales_policy` | - | - |  |  |  |  |
| 9 | Do we sell anything that holds loose papers together? | `find_products` | - | - |  |  |  |  |
| 10 | Which companies am I a member of, and which one is this? | `list_my_companies` | - | - |  |  |  |  |
| 11 | Who has access to our company account? | `list_company_members` | - | - |  |  |  |  |
| 12 | What month does our fiscal year start? | `get_company_settings` | - | - |  |  |  |  |
| 13 | What is our monthly revenue target? | `get_company_playbook` | - | - |  |  |  |  |
| 14 | What's in my draft order right now? | `view_draft` | - | - |  |  |  |  |
| 15 | Did my last CSV import finish? | `get_import_status` | - | - |  |  |  |  |
| 16 | Is the sales report ready yet? | `get_report_status` | - | - |  |  |  |  |
| 17 | What has happened in the company lately? | `list_recent_events` | - | - |  |  |  |  |
| 18 | How is our sales data organised? Which tables are there? | `describe_schema` | - | - |  |  |  |  |
| 19 | Why did the old spreadsheet give a wrong total revenue? | `compare_designs` | question=total_revenue | - |  |  |  |  |
| 20 | Add 3 units of the stapler to my draft order. | `add_to_draft` | product=stapler, quantity=3 | - |  |  |  |  |
| 21 | Throw away my draft order, I want to start over. | `clear_draft` | - | - |  |  |  |  |
| 22 | I have checked my draft. Record it as an order now. | `submit_draft` | - | - |  |  |  |  |
| 23 | Record an order now for Al-Noor Traders: 2 staplers. I confirm the details. | `create_order` | customer=Al-Noor | - |  |  |  |  |
| 24 | Import these orders: customer,order_date,product,quantity Al-Noor Traders,2026-11-03,Stapler,2 Al-Noor Traders,2026-11-04,Stapler,1 | `bulk_import_orders` | csv=customer,order_date,product,quantity | - |  |  |  |  |
| 25 | Build the sales report for the whole of 2025. | `start_sales_report` | year=2025 | task-status |  |  |  |  |
| 26 | Generate a sales report covering March 2026 to August 2026. | `generate_sales_report` | from=2026-03, to=2026-08 | task-status |  |  |  |  |
| 27 | Set our sales threshold to 500000. | `update_company_settings` | sales_threshold=500000 | - |  |  |  |  |
| 28 | Invite sara@example.com to our company as a member. | `invite_member` | email=sara@example.com | - |  |  |  |  |
| 29 | Remove ali@example.com from the company. | `remove_member` | email=ali@example.com | - |  |  |  |  |
| 30 | Save this as a new policy document called warranty.md: Electrical items carry a six month warranty. | `add_policy_document` | name=warranty | - |  |  |  |  |
