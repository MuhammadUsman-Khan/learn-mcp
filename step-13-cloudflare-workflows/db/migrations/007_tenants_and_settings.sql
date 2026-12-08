-- Multi-tenancy (step 7). Every tenant database gets the same migrations, so
-- both tables exist everywhere. The registry is read from the shared database
-- only. A company with no row is on the shared tier.
CREATE TABLE public.tenants (
  org_id     text PRIMARY KEY CHECK (org_id <> ''),
  tier       text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of a Worker binding, never a connection string.
  db_binding text NOT NULL CHECK (db_binding <> ''),
  CHECK ((tier = 'shared') = (db_binding = 'HYPERDRIVE'))
);
-- A dedicated database belongs to one company. Unique indexes see every row,
-- whatever row-level security hides.
CREATE UNIQUE INDEX one_company_per_dedicated_database ON public.tenants (db_binding) WHERE tier = 'enterprise';

CREATE TABLE public.company_settings (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  currency                text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14,2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
  updated_by              text NOT NULL,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Changing a company's tier is an operator's job (npm run tenant:set).
GRANT SELECT ON public.tenants TO stockroom_app;
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;
REVOKE TRUNCATE ON public.tenants, public.company_settings FROM PUBLIC, stockroom_app, CURRENT_USER;
