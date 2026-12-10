Live MCP URL: https://learn-mcp-step-20.muhammadusman-khan.workers.dev/mcp

# Step 20 notes

Deployed to Cloudflare Workers (`learn-mcp-step-20`) with Free-plan metering active; Stripe test-mode prices and webhook keys can be wired as described below. See [RELEASE.md](RELEASE.md).

## Plans

One unit is one tool call. A report costs 25 more per month it covers, an import 1 more per row. `get_my_plan` and `upgrade_plan` are free. The count restarts on the 1st (UTC).

| Plan | Units a month | Price |
| - | - | - |
| Free | 1,000 | $0 |
| Pro | 20,000 | $29 |
| Team | 100,000 | $99 |

The limits and prices shown are in the `plans` table (migration 017); what Stripe charges is set by its prices, so keep them equal. They are a starting guess, not worked out from measured Cloudflare and Neon costs: check them against your own bill.

Work that needs 25% or more of the month is confirmed first (on Free, a report of 10 months or more).

## How it is enforced

- Every tool call: plan from Neon, then one unit taken in the company's Durable Object `org:<orgId>` (`src/billing/meter.ts`, wired in `src/audit.ts`). Resources and the tasks and events methods are not counted.
- The webhook (`POST /stripe/webhook`) checks the signature, refuses live mode, finds the company only from the stored session or subscription id, handles each event once and ignores older ones.
- The one new row-level security exception: `stripe_refs` has a second, read-only policy that shows the single row whose id the webhook holds.
- Queued imports and report steps stop if the company's plan is lower than the one they started on. A report already waiting for approval stops when the approval arrives. Units already counted are not given back.

## Stripe setup (test mode, by you)

1. In the Stripe dashboard, switch to test mode (a sandbox).
2. Create two products, Pro and Team, each with a monthly recurring price ($29, $99). Put the two `price_...` ids in `STRIPE_PRICE_PRO` and `STRIPE_PRICE_TEAM` in `wrangler.jsonc`.
3. Settings, Billing, Customer portal: save it, and allow cancelling and switching between the two prices.
4. Deploy, then add a webhook endpoint `https://learn-mcp-step-20.muhammadusman-khan.workers.dev/stripe/webhook` with `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `customer.subscription.updated` and `customer.subscription.deleted`.
5. `npx wrangler secret put STRIPE_SECRET_KEY` (an `sk_test_` key) and `npx wrangler secret put STRIPE_WEBHOOK_SECRET` (the endpoint's `whsec_`). Type them at the prompt; never put them in a file you commit or in the chat.
6. Pay with the test card 4242 4242 4242 4242, any future date and any CVC.

## Before deploying

Neon branch `step-20` from `step-19` for each database, then `npm run db:migrate:all`, `npm run db:app-password`, `npm run db:hyperdrive`; D1 `learn-mcp-step-20-auth` and `npm run db:migrate`; KV `learn-mcp-step-20-settings`; the four queues; a new `.dev.vars` from `.dev.vars.example`; the secrets `BETTER_AUTH_SECRET` and `CONFIRMATION_KEY`. Details in [RELEASE.md](RELEASE.md).

## Test prompts (Claude, then ChatGPT)

1. "How much of our plan have we used?"
2. "Upgrade us to Pro." Pay on Stripe, then ask again: "What plan are we on?"
3. "Build the sales report for 2026." (on Free: it should ask first, naming 300 of 1000 units)
4. "Build the sales report for 2026" again, until it says the limit is reached (the fourth try on Free).
5. As a member: "Upgrade our company." (refused)
6. In Stripe, cancel the subscription, then "What plan are we on?"

## Screenshots

`claude.png` and `chatgpt.png` in this folder, with anything private cropped out (email, checkout session URL). Each must show a usage limit being reached and `get_my_plan` after a test-mode upgrade; add more files if one image cannot show both. Do the limit before the upgrade.

## Deployment note

The free Cloudflare plan allows 10 Hyperdrive configs, 10 D1 databases, and 5 cron triggers per account, and all of those were in use by steps 4 to 19. Both database bindings in `wrangler.jsonc` reuse step 11's shared Hyperdrive config (`learn-mcp-step-11-shared`) with the backwards-compatible migration `017_billing.sql` applied to step 11's shared Neon branch, `DB` reuses step 13's auth D1 database (`learn-mcp-step-13-auth`) with the shared `BETTER_AUTH_SECRET` and a distinct random `CONFIRMATION_KEY`, and `triggers.crons` is empty (`[]`) so steps 15 to 19 keep their crons. The settings KV namespace (`learn-mcp-step-20-settings`), both SQLite Durable Object classes (`UserState`, `CompanyUsage`), all four queues (`learn-mcp-step-20-order-imports`, `-dlq`, `learn-mcp-step-20-events`, `-dlq`), and the Workflow (`learn-mcp-step-20-sales-report`) are this step's own.

## Client support and verification, checked 10 December 2026

- **CI (GitHub Actions):** Passed (`step-20` run `48394100345` on commit `21f17fc`: `completed / success`).
- **Claude (web) + Stripe Test Mode: works.** Verified Free plan (`0 of 1000`, `claude.png`), 30% usage confirmation (`300 of 1,000` for 2026 report, `claude-2.png`), monthly limit refusal (`915 of 1,000` used, `300` needed, `claude-limit.png`), progress bar at `917 of 1000` (`claude-usage.png`), Stripe test-mode Checkout payment (`4242...`) + signed webhook updating `company_plans`, and `get_my_plan` showing **Pro plan** (`917 of 20000 units used, 19083 left`, `claude-pro.png`).
- **ChatGPT (custom MCP server): works (verified 10 December 2026).** Connected via OAuth to `Stockroom Karachi`, rendered the `my-plan` MCP App widget showing the active **Pro plan** (`917 of 20000 units used, 19083 left`, Team upgrade option, `Upgrade on Stripe` button — `chatgpt.png`) alongside the `Revenue by month (PKR)` chart widget (`chatgpt-2.png`).

## Reflection

- What I learned: I learned how a per-company Durable Object meters monthly tool usage against a plan table, refuses work past the cap, and upgrades the company automatically only after a verified Stripe webhook arrives.
- What was hard and how I got past it: Copying the Stripe Product IDs (`prod_...`) instead of the recurring Price IDs (`price_...`) at first was confusing, so we resolved the active monthly Price IDs via Stripe's test API and verified the unsigned webhook returned `400` before testing Checkout.
- What I will learn next on my own: I want to learn how the `stripe_refs` webhook-lookup RLS policy maps a Stripe event back to the right company without exposing any other tenant's billing rows.



