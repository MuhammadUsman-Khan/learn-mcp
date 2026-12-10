# Manual evaluation: 25 realistic Stockroom Inventory prompts

Run these prompts in **claude.ai** (or Claude Desktop) and **ChatGPT** against the deployed staging or production server with the `hardware` sample dataset seeded. Record `pass` or `FAIL` (with what went wrong) after running them live.

**Status:** Verified live in both `claude.ai` and `ChatGPT` (`https://learn-mcp-step-21.muhammadusman-khan.workers.dev/mcp`, `Stockroom Karachi` seeded with `hardware`) across all 5 widgets and both Extras; full 25-prompt sweep & Claude Desktop pass optional/remaining.

| # | Role | Prompt | Expected tool & key args | Expected screen | claude.ai | Claude Desktop | ChatGPT |
| - | - | - | - | - | - | - | - |
| 1 | Staff | Show me our current stock levels. | `list_stock` `{}` | `stock-table` | _pending_ | _pending_ | _pending_ |
| 2 | Staff | Which products are low or out of stock right now? | `list_stock` `{ status: "attention" }` | `stock-table` | pass (`claude-2.png`) | _pending_ | pass (`chatgpt-2.png`) |
| 3 | Staff | How many wood screws do we have left? | `list_stock` `{ search: "screw" }` | `stock-table` | _pending_ | _pending_ | _pending_ |
| 4 | Staff | Show me the details, suppliers and recent movements for HW-003. | `get_product` `{ product: "HW-003" }` | none (text) | _pending_ | _pending_ | _pending_ |
| 5 | Manager | Who are our suppliers and what are their payment terms and lead times? | `list_suppliers` `{}` | none (text, Indus Paints note treated as data) | _pending_ | _pending_ | _pending_ |
| 6 | Manager | What should we reorder this week? Just give me the suggestions, do not open a form yet. | `suggest_reorders` `{}` | none (text) | _pending_ | _pending_ | _pending_ |
| 7 | Manager | I want to review and adjust the reorder quantities before placing purchase orders. | `open_reorder_form` `{}` | `reorder-form` | pass (`claude-3.png`) | _pending_ | pass (`chatgpt-3.png`) |
| 8 | Manager | Give me an overview of our stock health and open purchase orders. | `show_inventory_dashboard` `{}` | `dashboard` | pass (`claude.png`) | _pending_ | pass (`chatgpt.png`) |
| 9 | Manager | List all open purchase orders that still need approval or delivery. | `list_purchase_orders` `{ open: true }` | none (text) | _pending_ | _pending_ | _pending_ |
| 10 | Staff | Show me purchase order PO-1001. | `get_purchase_order` `{ po_no: "PO-1001" }` | `po-card` | _pending_ | _pending_ | pass (`chatgpt-5.png`) |
| 11 | Staff | Create a purchase order with Lahore Fasteners for 50 boxes of HW-001 and 40 boxes of HW-002. | `create_purchase_order` `{ supplier: "Lahore Fasteners", lines: [...] }` | none (text) | _pending_ | _pending_ | _pending_ |
| 12 | Manager | Approve purchase order PO-1001. | `approve_purchase_order` `{ po_no: "PO-1001" }` | none (text) | _pending_ | _pending_ | _pending_ |
| 13 | Staff | The delivery for PO-1001 just arrived in full. Mark it received. | `receive_delivery` `{ po_no: "PO-1001" }` | none (text) | _pending_ | _pending_ | _pending_ |
| 14 | Manager | Cancel purchase order PO-1002. | `cancel_purchase_order` `{ po_no: "PO-1002" }` (asks confirmation `CANCEL`) | none (text) | _pending_ | _pending_ | _pending_ |
| 15 | Staff | Record that we sold 4 boxes of HW-001 today. | `record_stock_movement` `{ product: "HW-001", delta: -4, reason: "sold" }` | none (text) | _pending_ | _pending_ | _pending_ |
| 16 | Staff | A customer returned 2 units of HW-003. Add them back to stock. | `record_stock_movement` `{ product: "HW-003", delta: 2, reason: "returned" }` | none (text) | _pending_ | _pending_ | _pending_ |
| 17 | Manager | Write off 3 damaged tins of HW-005 as a stock adjustment. | `record_stock_movement` `{ product: "HW-005", delta: -3, reason: "adjustment" }` (asks confirmation `WRITEOFF`) | none (text) | _pending_ | _pending_ | _pending_ |
| 18 | Staff | Start a draft purchase order for Lahore Fasteners with 50 boxes of HW-001. | `add_to_po_draft` `{ supplier: "Lahore Fasteners", product: "HW-001", quantity: 50 }` | none (text) | pass (`claude-4.png`) | _pending_ | _pending_ |
| 19 | Staff | What is currently in my purchase order draft? | `view_po_draft` `{}` | none (text) | pass (`claude-4.png`) | _pending_ | pass (read Claude draft) |
| 20 | Staff | Submit my purchase order draft now. | `submit_po_draft` `{}` | none (text) | _pending_ | _pending_ | pass (`chatgpt-5.png`) |
| 21 | Staff | Discard my purchase order draft and start over. | `clear_po_draft` `{}` (asks confirmation `CLEAR`) | none (text) | _pending_ | _pending_ | _pending_ |
| 22 | Manager | What plan is our company on and how many monthly units do we have left? | `get_my_plan` `{}` | `my-plan` | pass (`claude-5.png`) | _pending_ | pass (`chatgpt-4.png`) |
| 23 | Manager | Upgrade our company to the Pro plan. | `upgrade_plan` `{ plan: "pro" }` (opens Stripe outside chat) | none (link/elicitation) | _pending_ | _pending_ | _pending_ |
| 24 | Manager | What is our company's currency and staff purchase-order approval limit? | `get_company_settings` `{}` | none (text) | _pending_ | _pending_ | _pending_ |
| 25 | Manager | Raise our staff purchase-order approval limit to 250. | `update_company_settings` `{ approval_limit: 250 }` (asks confirmation `CHANGE`) | none (text) | _pending_ | _pending_ | _pending_ |

## Fallback checks

- **No widget host (or plain-text client):** every screen tool (`list_stock`, `open_reorder_form`, `get_purchase_order`, `show_inventory_dashboard`, `get_my_plan`) still returns complete text and `structuredContent`, and `suggest_reorders` + `create_purchase_order` cover the reorder flow without the form.
- **No elicitation:** destructive tools (`cancel_purchase_order`, negative `record_stock_movement` adjustment, `clear_po_draft`, `update_company_settings`, `invite_member`, `remove_member`) fall back to the two-call HMAC `confirmation_token` flow; `upgrade_plan` returns the Stripe Checkout URL directly in text.
