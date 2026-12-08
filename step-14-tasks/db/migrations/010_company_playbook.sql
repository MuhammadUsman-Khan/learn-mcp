-- Company playbook (step 10): each company's targets, product terms and sign-off
-- steps, kept as plain data. The server builds the company-playbook skill from
-- this row. The tool checks each value; these checks bound what can be stored.
CREATE TABLE public.company_playbook (
  org_id                 text PRIMARY KEY CHECK (org_id <> ''),
  monthly_revenue_target numeric(14,2) CHECK (monthly_revenue_target >= 0),
  product_terms          jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(product_terms) = 'array' AND length(product_terms::text) <= 10000),
  signoff_steps          jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(signoff_steps) = 'array' AND length(signoff_steps::text) <= 5000),
  updated_by             text NOT NULL,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (CASE WHEN jsonb_typeof(product_terms) = 'array' THEN jsonb_array_length(product_terms) <= 20 END),
  CHECK (CASE WHEN jsonb_typeof(signoff_steps) = 'array' THEN jsonb_array_length(signoff_steps) <= 10 END)
);

ALTER TABLE public.company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_playbook
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON public.company_playbook TO stockroom_app;
REVOKE TRUNCATE ON public.company_playbook FROM PUBLIC, stockroom_app, CURRENT_USER;
