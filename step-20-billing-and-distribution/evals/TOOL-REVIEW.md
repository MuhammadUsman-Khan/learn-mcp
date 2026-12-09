# Tool set review

Read from the 31 tools' descriptions before any eval run. These are places a model could confuse, with a proposal for each. **Nothing has been changed: you decide**, after the eval and the manual pass show which really get confused.

| Overlap | Prompts that probe it | Proposal | Decision |
| - | - | - | - |
| `start_sales_report` (one year) and `generate_sales_report` (a range of months) build the same report | 25, 26 | Keep `generate_sales_report` only (a year is a 12-month range), once clients without Tasks have been checked with it | |
| `get_sales_summary` (chart) and `answer_business_question` (text) both answer "top customers" and "revenue by month" | 1 to 5 | Keep both; if confused, say in the first line of each which one draws a chart | |
| `list_recent_events`, `list_orders`, `get_import_status` and `get_report_status` could each answer "what's new?" | 6, 15, 16, 17 | Keep; make `list_recent_events` the stated answer for "what's new?" | |
| `create_order`, `open_order_form` and `add_to_draft` then `submit_draft` all record an order | 7, 20, 22, 23 | Keep; each serves a different way of working | |
| `search_sales_policy` and `get_company_playbook` both hold company rules and terms | 8, 13 | Keep; if confused, name "targets and sign-off" against "written policies" | |
| `list_order_options` is only for the order form, but the model sees it | none | Mark it app-only (`_meta.ui.visibility: ["app"]`) | |
