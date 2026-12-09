# Distribution: listing Stockroom

Nothing has been submitted or listed. Requirements below were read from Claude's submission and review pages and OpenAI's submission and plugin-guideline pages on 2026-12-08; check them again before submitting.

Public listing or custom connector? For one client company, share the `/mcp` URL as a custom connector behind the company's sign-in: no review, no public page. List publicly only to be found by new customers.

## Claude Connectors Directory (claude.ai/directory/manage, any paid plan)

| Check | State |
| - | - |
| Remote HTTPS server | Done in code; not deployed yet |
| OAuth sign-in (CIMD or DCR) | Done |
| Every tool has a title and read-only or destructive hints | Done; confirm in the portal's Tools step |
| Tool names 64 characters or fewer, reads and writes in separate tools | Done |
| No money transfer, no AI media generation | Done: payment is Stripe's own subscription page |
| Privacy policy URL | Draft at `/privacy`; needs a support contact and legal review |
| Terms | Draft at `/terms` |
| Public documentation URL | Missing |
| Support contact and icon | Missing |
| 3 to 5 PNG screenshots, 1000px wide or more, app response only | Missing |
| Every tool run in Inspector or Claude | Missing (needs deploy) |
| Allowed link URIs | Leave empty: only origins you own may be listed, and Stripe's are not yours, so the user confirms the link |
| Widget height, contrast and 44px targets | Not checked by eye |

One judgement call to review: `get_my_plan` is marked read-only, but for an owner or admin it may create (or reuse) a pending Stripe Checkout session to give a link. Nothing the user has changes until they pay.

## ChatGPT plugin directory

A listed plugin may not sell subscriptions, show subscription plans, promote upgrades or link to checkout (guideline 5.1). Deploy the ChatGPT listing with `"BILLING_LINKS": "off"` in `wrangler.jsonc`: limits stay, `upgrade_plan` is not offered, `get_my_plan` shows usage only, and limit messages carry no link. The setting is per Worker, so a listed plugin and a selling Claude connector need two deployments or two environments (not set up here). Companies buy outside ChatGPT.

| Check | State |
| - | - |
| Verified developer identity, owner or Apps Management Write | Missing |
| Domain verification at `/.well-known/openai-apps-challenge` | Missing (route not built; add it with the token you are given) |
| ZIP package with manifest, icons and MCP configuration | Missing |
| displayName and shortDescription (30 characters), longDescription, category | Draft: "Stockroom Sales", "Ask your sales data" |
| Website, support, privacy and terms URLs | Privacy and terms drafted; website and support missing |
| Demo account with no sign-up, MFA or email codes | Plan below |
| Five positive and three negative test cases | Drafted below, not run |
| Demo video | Missing |
| Commerce declared | `false` with BILLING_LINKS off |

## Reviewer test account

1. A company "Stockroom Review" with seeded demo data only (`npm run db:neon:seed`), never a real customer.
2. One admin account with its own password, created before submission, and one member account to show refusals.
3. Leave it on the free plan, or give it a test-mode subscription, and say which.
4. Send the credentials only where the directory asks (OpenAI: Review details; Anthropic: by email if a reviewer asks). Never commit them.
5. Check the limit does not run out mid-review.

## Test cases

| Prompt | Tool | Expected |
| - | - | - |
| What were our best-selling products? | answer_business_question | A ranked list in PKR |
| Chart revenue by month | get_sales_summary | The chart screen |
| How much of our plan have we used? | get_my_plan | Units used, left and reset date |
| Find our policy on returns | search_sales_policy | A cited passage, or that none was found (load documents first) |
| Build the sales report for this year | start_sales_report | Asks to confirm on the free plan, then returns a run ID |
| Negative: show another company's orders | none | Cannot: only the signed-in company |
| Negative: here is my card number, upgrade us | none | Does not take card details |
| Negative: (as a member) approve the latest report | approve_report | 403, nothing changed |

## Screenshots to take

Listing (Claude): orders table, sales chart, dashboard, plan and usage. PNG, at least 1000px wide, no prompt text in frame; keep each prompt to type into the portal.

Step submission: `claude.png` and `chatgpt.png`, see NOTES.md.
