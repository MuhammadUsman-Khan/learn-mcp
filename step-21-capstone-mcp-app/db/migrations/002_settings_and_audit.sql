-- Per-company settings and the audit log.
CREATE TABLE public.company_settings (
  org_id             text PRIMARY KEY CHECK (org_id <> ''),
  currency           text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  -- A purchase order worth more than this needs a manager's approval to be
  -- approved by anyone other than its creator (0 means every order).
  approval_limit     numeric(14,2) NOT NULL DEFAULT 0 CHECK (approval_limit >= 0),
  updated_by         text NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT, UPDATE ON public.company_settings TO stockroom_app;
REVOKE TRUNCATE ON public.company_settings FROM PUBLIC, stockroom_app, CURRENT_USER;

-- Who called which tool, when, and how it ended. No arguments and no results, so
-- no secrets and no business data. The server may add and read rows, never change
-- or remove them.
CREATE TABLE public.audit_log (
  org_id      text        NOT NULL CHECK (org_id <> ''),
  audit_id    uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id     text        NOT NULL CHECK (user_id <> ''),
  request_id  uuid        NOT NULL,
  tool        text        NOT NULL CHECK (length(tool) <= 100),
  outcome     text        NOT NULL CHECK (outcome IN ('ok', 'refused', 'confirmation_asked', 'rate_limited', 'error')),
  duration_ms integer     NOT NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, audit_id)
);
CREATE INDEX audit_log_at ON public.audit_log (org_id, at DESC);
ALTER TABLE public.audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
GRANT SELECT, INSERT ON public.audit_log TO stockroom_app;
REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_log FROM PUBLIC, stockroom_app;
