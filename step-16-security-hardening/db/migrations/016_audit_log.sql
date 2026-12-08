-- The audit log (step 16): who called which tool, when, and how it ended. No
-- arguments and no results, so no secrets and no customer data. The server may
-- add and read rows, never change or remove them.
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
