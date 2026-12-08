-- Year-end sales reports (step 13). One row per run, with the run ID as its key.
-- The row, not the Workflow instance, says who owns a run and how it ended,
-- because Cloudflare deletes a finished instance's state after a few days.
CREATE TABLE public.reports (
  org_id       text NOT NULL CHECK (org_id <> ''),
  report_id    uuid NOT NULL,
  user_id      text NOT NULL CHECK (user_id <> ''),
  year         int  NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  status       text NOT NULL DEFAULT 'running'
    CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  current_step text NOT NULL DEFAULT 'queued',
  summary      jsonb,
  reason       text,
  approver_id  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id),
  -- A published report always says who approved it and when.
  CHECK (status <> 'published' OR (summary IS NOT NULL AND approver_id IS NOT NULL AND published_at IS NOT NULL))
);
CREATE INDEX reports_latest ON public.reports (org_id, created_at DESC);

ALTER TABLE public.reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- Who asked for a report and for which year can never be changed.
GRANT SELECT, INSERT ON public.reports TO stockroom_app;
GRANT UPDATE (status, current_step, summary, reason, approver_id, published_at) ON public.reports TO stockroom_app;
REVOKE TRUNCATE ON public.reports FROM PUBLIC, stockroom_app, CURRENT_USER;
