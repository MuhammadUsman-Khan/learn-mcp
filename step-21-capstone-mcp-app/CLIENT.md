# Client handover: Stockroom Inventory

> **Validation status:** Discovery notes, one-page proposal, pricing, and acceptance criteria are prepared for a small regional hardware distributor (simulated client brief based on Stockroom's target profile). Live demo feedback and acceptance test pass/fail results will be filled in after the live deployment and client walkthrough.

## 1. Discovery notes (30-minute interview summary)

- **Client profile:** Regional wholesale hardware & building-supplies distributor (~12 staff: 1 owner/manager, 2 branch supervisors, 9 warehouse/counter staff; ~250–600 active SKUs across 8–15 suppliers).
- **How they track stock today:** Daily sales and counter withdrawals are logged in a shared spreadsheet; reorder checks happen once a week by walking the shelves and texting suppliers on WhatsApp.
- **Top pain points:**
  1. **Silent stockouts on fast movers** (screws, drills, paint) because on-hand and on-order quantities live in separate files.
  2. **Over-ordering or duplicate purchase orders** when two clerks message the same supplier or re-send an order after a dropped connection.
  3. **No approval guardrail:** the owner wants staff to prepare purchase orders freely, auto-approve small routine reorders up to a threshold, and require manager sign-off on larger orders — without slowing down the counter.
  4. **Zero appetite for another heavy ERP UI:** staff already use Claude and ChatGPT daily and want to ask plain questions ("what is low?", "build a PO for Lahore Fasteners") and see clean visual tables/forms right inside chat.

## 2. One-page proposal

**Product:** **Stockroom Inventory** — a multi-tenant MCP App that runs directly inside Claude and ChatGPT.

### In scope (v1)

- **Multi-company sign-in & roles:** Secure OAuth 2.1 + PKCE sign-in, strict company isolation (row-level security), and two roles: **Manager** (approve any PO, cancel POs, set currency & staff approval limit, manage members, manage billing) and **Staff** (check stock, draft/create POs, approve up to the company's limit, receive deliveries, log sales/returns/counts).
- **Ledger-backed inventory & purchasing:** 3NF Postgres schema (`suppliers`, `products`, `supplier_products`, `purchase_orders`, `purchase_order_lines`, `stock_movements`). Stock on hand is always derived from the immutable ledger, with row locks preventing negative stock under concurrent sales.
- **Interactive screens chosen from intent:**
  - `stock-table` (`list_stock`) — filterable stock table with `ok` / `low` / `out` badges
  - `reorder-form` (`open_reorder_form`) — pre-filled reorder quantities grouped by preferred supplier, editable before one-click PO creation
  - `po-card` (`get_purchase_order`) — purchase order detail card with status, line items, and totals
  - `dashboard` (`show_inventory_dashboard`) — KPI cards (products, units, value, low/out counts, open POs) + urgent low-stock & open PO lists
  - `my-plan` (`get_my_plan`) — live monthly usage bar and self-serve Stripe upgrade button
- **Multi-turn PO drafts (Durable Objects):** Build a supplier order across multiple chat messages (`add_to_po_draft`, `view_po_draft`, `clear_po_draft`, `submit_po_draft`) with idempotent submission so retries never create duplicate orders, and 24-hour auto-expiry for abandoned drafts.
- **Safety & auditability:** Scope-gated writes (`stock` / `stock:write`), HMAC-sealed confirmations before destructive actions (`cancel_purchase_order`, stock write-offs, clearing drafts, changing settings, member changes), prompt-injection quoting on supplier/order notes, and an append-only per-company `audit_log`.
- **Self-serve plans & billing:** Monthly unit metering per company with Stripe Checkout upgrades (outside chat) and signed webhook fulfillment.

### Out of scope (v1)

- Automatic supplier emailing / WhatsApp dispatch when a PO is approved (v1 records approval; staff send the PO number to the supplier).
- Partial delivery tracking on a single PO (use `record_stock_movement` for partial counts; `receive_delivery` marks a full approved PO received).
- Barcode/scanner hardware integration, accounting/ERP ledger sync, or multi-warehouse bin transfers.
- Document Q&A over PDF supplier contracts (`pgvector`), SSO/SAML, or dedicated single-tenant databases (available as paid add-ons if a larger client requires them).

## 3. Pricing and unit economics

| Plan | Monthly price | Included usage | Target company |
| - | - | - | - |
| **Free** | \$0 / month | 1,000 units / month | Trial & micro-shop evaluation |
| **Pro** | \$29 / month | 20,000 units / month | Single-warehouse distributor (5–15 staff) |
| **Team** | \$99 / month | 100,000 units / month | Busy multi-staff distributor (15–40 staff) |

**Infrastructure cost behind the price (shared multi-tenant deployment):**

- **Cloudflare Workers Paid (\$5/mo base):** includes 10M requests/mo, 1M Durable Object requests/mo, 5B D1 reads, and 10M KV reads. At 20,000 tool calls/month per Pro company (~1–2 DO calls + 1 Hyperdrive query + 1 D1 check per call), marginal Cloudflare cost is **< \$0.25 / company / month**.
- **Neon Postgres Launch (~\$19/mo shared compute + storage):** one shared database with forced RLS comfortably serves 20–50 small companies (< 50 MB each), putting amortized database cost at **\$0.50–\$1.00 / company / month**.
- **Stripe processing (2.9% + \$0.30):** ~\$1.14 on a \$29 Pro plan, ~\$3.17 on a \$99 Team plan.
- **Total direct cost per Pro customer:** **~\$2.00–\$2.50 / month** (~91% gross margin), while per-company unit caps protect against runaway loops or bot abuse.

## 4. Live demo feedback

- **Date:** _pending live demo_
- **Participants:** _pending_
- **What worked well:** _pending_
- **Questions / friction raised:** _pending_
- **Changes made after feedback:** _pending_

## 5. Client acceptance tests

Each criterion is phrased in the client's own words and will be marked `PASSED` or `FAILED` after the client tests the deployed server in Claude and ChatGPT:

| # | Acceptance test (client's words) | Expected outcome | Result |
| - | - | - | - |
| 1 | "Show me everything that is running low or out of stock, and open a reorder form so I can tweak the quantities before ordering." | `list_stock` (`attention`) shows `stock-table` with low/out items; `open_reorder_form` opens `reorder-form` grouped by supplier and places a PO only when clicked. | _pending live demo_ |
| 2 | "Let my warehouse clerk build a purchase order for Lahore Fasteners over two messages, submit it, and make sure retrying never creates two POs." | `add_to_po_draft` accumulates lines in the clerk's DO draft; `submit_po_draft` creates one `pending_approval` PO and empties the draft. | _pending live demo_ |
| 3 | "Set our staff approval limit to \$100: a clerk can approve an \$80 PO, gets blocked on a \$300 PO, and I (manager) can approve or cancel it with confirmation." | `update_company_settings` (confirmed) sets `approval_limit = 100`; staff approval succeeds ≤ 100 and fails > 100; manager approves or cancels (`CANCEL` confirmation). | _pending live demo_ |
| 4 | "When a delivery arrives, mark the PO received and check that stock goes up; if someone enters a damaged write-off, make them confirm it first." | `receive_delivery` transitions approved PO to `received` and adds ledger rows; negative `adjustment` asks for `WRITEOFF` confirmation before updating stock. | _pending live demo_ |
| 5 | "Prove that another company signed in to the same app cannot see our products, suppliers, drafts, or purchase orders." | Second company (`grocery` dataset) sees only `GR-*` items and 0 of Company A's `HW-*` items, POs, or drafts. | _pending live demo_ |
