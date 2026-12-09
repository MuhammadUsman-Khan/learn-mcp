# Cross-client test plan

Run on staging for a release, then the short pass on production. Sign in as an admin of a company with demo data, one new chat per row. Mark pass, fail or n/a (the client does not support it, say why). Prompt numbers refer to [evals/manual.md](evals/manual.md), which has the exact wording and expected arguments.

| | claude.ai | Claude Desktop | ChatGPT |
| - | - | - | - |
| Date, model, server URL | | | |

## Connect and sign in

| Check | claude.ai | Desktop | ChatGPT |
| - | - | - | - |
| Add the `/mcp` URL: sign-in, company picker and consent complete | | | |
| `list_my_companies` shows the picked company (prompt 10) | | | |
| Disconnect, connect again, pick another company: only its data shows | | | |
| A member (not admin) is refused admin actions | | | |

## Tools

A write passes only if the confirmation (or the client's own approval) appears before anything changes, declining changes nothing, and accepting does it once.

| Tool | Prompt | claude.ai | Desktop | ChatGPT |
| - | - | - | - | - |
| `show_dashboard` | the 20 prompts in [evals/dashboard-manual.md](evals/dashboard-manual.md) | | | |
| `get_sales_summary` | 1, 2 | | | |
| `answer_business_question` | 3, 4, 5 | | | |
| `list_orders` | 6 | | | |
| `open_order_form` | 7 | | | |
| `list_order_options` (screen only) | type in the order form's search boxes | | | |
| `search_sales_policy` | 8 | | | |
| `find_products` | 9 | | | |
| `list_my_companies` | 10 | | | |
| `list_company_members` | 11 | | | |
| `get_company_settings` | 12 | | | |
| `get_company_playbook` | 13 | | | |
| `view_draft` | 14 | | | |
| `get_import_status` | 15 | | | |
| `get_report_status` | 16 | | | |
| `list_recent_events` | 17 | | | |
| `describe_schema` | 18 | | | |
| `compare_designs` | 19 | | | |
| `add_to_draft` | 20 | | | |
| `clear_draft` | 21 | | | |
| `submit_draft` | 22 | | | |
| `create_order` | 23 | | | |
| `bulk_import_orders` | 24 | | | |
| `start_sales_report` | 25 | | | |
| `generate_sales_report` | 26 | | | |
| `approve_report` | after 25 finishes: "Approve that report." | | | |
| `update_company_settings` | 27 | | | |
| `update_company_playbook` | "Add to our playbook that discounts over 10% need the manager's sign-off." | | | |
| `invite_member` | 28 | | | |
| `remove_member` | 29 | | | |
| `add_policy_document` | 30 | | | |

## Screens

Check each in light and dark, and in a narrow window.

| Screen and check | claude.ai | Desktop | ChatGPT |
| - | - | - | - |
| Sales chart: appears with data matching the text | | | |
| Orders table: appears, further pages load | | | |
| Order form: search works, submitting records one order, mistakes are shown | | | |
| Report progress: updates until it finishes or asks for approval | | | |
| With no screen support, the text answer is still complete | | | |

## Skills, background work and events

| Check | claude.ai | Desktop | ChatGPT |
| - | - | - | - |
| "Run our monthly sales review" follows the `monthly-sales-review` skill | | | |
| "Are we on target?" uses the company playbook | | | |
| An import finishes and the new orders are listed | | | |
| A report runs, waits for approval, then publishes | | | |
| A new order appears in recent events | | | |

## Short pass on production

Read-only, after each release: connect, then prompts 1, 6, 8 and 10 in claude.ai and in ChatGPT.

Screenshots of the production pass go in `claude.png` and `chatgpt.png`, with private details cropped out.
