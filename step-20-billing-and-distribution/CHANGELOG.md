# Changelog

What a client could notice, newest first. The version is the one in `package.json` and `src/index.ts`.

## 1.0.0 (not released)

- Plans (free, pro, team) with monthly usage limits per company, `get_my_plan` with its screen, and `upgrade_plan` through Stripe Checkout (test mode).
- Year-long reports ask for confirmation on the free plan; a cancelled subscription stops queued reports and imports.

- First release of `learn-mcp-step-20`.
- New `show_dashboard` tool and dashboard screen: KPI cards, charts, order table, forecast, draft, import status, report run and order form, composed from the question.
- `monthly-sales-review` skill 1.1: the review is one dashboard.
- Separate staging Worker, a gated CI pipeline, a release and rollback runbook and a cross-client test plan.
