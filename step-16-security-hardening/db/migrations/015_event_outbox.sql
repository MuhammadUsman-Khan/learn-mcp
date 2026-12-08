-- Events (step 15). The outbox: an event is written in the same transaction as
-- the change that caused it, so a rolled-back order leaves no event and a
-- committed one never loses its event. published_at says the queue has it.
-- seq counts per company (a shared sequence would tell one company how busy the
-- others are). dedupe_key makes "once per order" and "once per month and
-- threshold" a rule of the database.
CREATE TABLE public.event_outbox (
  org_id       text   NOT NULL CHECK (org_id <> ''),
  event_id     uuid   NOT NULL,
  seq          bigint NOT NULL CHECK (seq >= 1),
  name         text   NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key   text   NOT NULL,
  user_id      text   NOT NULL CHECK (user_id <> ''),
  data         jsonb  NOT NULL,
  occurred_at  timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, seq),
  UNIQUE (org_id, dedupe_key)
);
CREATE INDEX event_outbox_unpublished ON public.event_outbox (org_id, seq) WHERE published_at IS NULL;

ALTER TABLE public.event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON public.event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- An event is never changed or removed by the server, only marked as sent.
GRANT SELECT, INSERT ON public.event_outbox TO stockroom_app;
GRANT UPDATE (published_at) ON public.event_outbox TO stockroom_app;
REVOKE TRUNCATE ON public.event_outbox FROM PUBLIC, stockroom_app, CURRENT_USER;
