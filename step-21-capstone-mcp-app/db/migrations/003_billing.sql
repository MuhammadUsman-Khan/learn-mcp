-- Plans and payment (extra: self-serve billing). Billing rows are read and written in the shared
-- database only, like the tenant registry, so a webhook has one place to look.

-- The catalog: the same for every company, so it has no org_id and the server
-- can only read it. A unit is one tool call; heavier work costs more (src/billing/plans.ts).
CREATE TABLE inventory.plans (
  plan          text PRIMARY KEY CHECK (plan IN ('free', 'pro', 'team')),
  title         text NOT NULL,
  monthly_units integer NOT NULL CHECK (monthly_units > 0),
  usd_per_month integer NOT NULL CHECK (usd_per_month >= 0)
);
INSERT INTO inventory.plans VALUES
  ('free', 'Free', 1000, 0), ('pro', 'Pro', 20000, 29), ('team', 'Team', 100000, 99);

-- A company with no row is on the free plan.
CREATE TABLE inventory.company_plans (
  org_id          text PRIMARY KEY CHECK (org_id <> ''),
  plan            text NOT NULL REFERENCES inventory.plans,
  customer_id     text,
  subscription_id text,
  -- Stripe's time of the event that set the plan. An older event changes nothing.
  changed_at      timestamptz NOT NULL
);

-- Which company a Checkout session or subscription belongs to, written by the
-- server before Stripe ever mentions it. The key is global: one owner per id.
CREATE TABLE inventory.stripe_refs (
  ref        text PRIMARY KEY CHECK (ref <> ''),
  org_id     text NOT NULL CHECK (org_id <> ''),
  user_id    text NOT NULL,
  plan       text NOT NULL REFERENCES inventory.plans,
  -- The Checkout page, kept so a repeated limit message reuses it.
  url        text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Every event already handled. Stripe delivers at least once.
CREATE TABLE inventory.stripe_events (
  event_id   text PRIMARY KEY,
  org_id     text NOT NULL CHECK (org_id <> ''),
  type       text NOT NULL,
  created    timestamptz NOT NULL,
  handled_at timestamptz NOT NULL DEFAULT now()
);

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['inventory.company_plans', 'inventory.stripe_refs', 'inventory.stripe_events'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', target);
  END LOOP;
END $$;

-- A webhook has no signed-in company. This lets it read the one row whose id it
-- already holds from a signed event, and nothing else (src/db.ts, companyOfStripeRef).
CREATE POLICY webhook_lookup ON inventory.stripe_refs FOR SELECT
  USING (ref = current_setting('app.stripe_ref', true));

GRANT SELECT ON inventory.plans TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON inventory.company_plans TO stockroom_app;
GRANT SELECT, INSERT ON inventory.stripe_refs, inventory.stripe_events TO stockroom_app;
REVOKE TRUNCATE ON inventory.plans, inventory.company_plans, inventory.stripe_refs, inventory.stripe_events
  FROM PUBLIC, stockroom_app, CURRENT_USER;

