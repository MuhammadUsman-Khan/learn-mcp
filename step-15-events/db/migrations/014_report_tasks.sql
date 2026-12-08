-- Reports as MCP tasks (step 14). The task ID is the report ID, so the same row
-- answers tasks/get. A report can now cover several years, wait for its owner to
-- confirm its size, and be cancelled.
ALTER TABLE public.reports
  ADD COLUMN start_month int NOT NULL DEFAULT 1 CHECK (start_month BETWEEN 1 AND 12),
  ADD COLUMN month_count int NOT NULL DEFAULT 12 CHECK (month_count BETWEEN 1 AND 36),
  -- Orders in the range, counted when the report asks to be confirmed.
  ADD COLUMN order_count int,
  -- Set once the figures are saved. From then on the task is completed for good,
  -- whatever later happens to publishing.
  ADD COLUMN built_at timestamptz,
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();

ALTER TABLE public.reports DROP CONSTRAINT reports_status_check;
ALTER TABLE public.reports ADD CONSTRAINT reports_status_check CHECK (status IN
  ('running', 'input_required', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

CREATE FUNCTION public.touch_report() RETURNS trigger LANGUAGE plpgsql AS
  $$ BEGIN NEW.updated_at := now(); RETURN NEW; END $$;
CREATE TRIGGER reports_touch BEFORE UPDATE ON public.reports
  FOR EACH ROW EXECUTE FUNCTION public.touch_report();

GRANT UPDATE (order_count, built_at) ON public.reports TO stockroom_app;
