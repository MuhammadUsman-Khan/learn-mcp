-- Background order imports (step 12). One row per import, and one per CSV row
-- once it is decided. Counts are always counted from import_rows, never added up
-- as they go, so a message delivered twice cannot inflate them.
CREATE TABLE public.imports (
  org_id     text NOT NULL CHECK (org_id <> ''),
  import_id  uuid NOT NULL,
  user_id    text NOT NULL CHECK (user_id <> ''),
  total      int  NOT NULL CHECK (total BETWEEN 1 AND 500),
  status     text NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'refused', 'send_failed')),
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE public.import_rows (
  org_id    text NOT NULL CHECK (org_id <> ''),
  import_id uuid NOT NULL,
  n         int  NOT NULL CHECK (n >= 1),
  status    text NOT NULL CHECK (status IN ('done', 'failed')),
  reason    text,
  PRIMARY KEY (org_id, import_id, n),
  FOREIGN KEY (org_id, import_id) REFERENCES public.imports (org_id, import_id) ON DELETE CASCADE
);

DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY['public.imports', 'public.import_rows'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', target);
  END LOOP;
END $$;

-- A recorded row is never changed, and of an import only its outcome can be.
GRANT SELECT, INSERT ON public.imports, public.import_rows TO stockroom_app;
GRANT UPDATE (status, reason) ON public.imports TO stockroom_app;
REVOKE TRUNCATE ON public.imports, public.import_rows FROM PUBLIC, stockroom_app, CURRENT_USER;
