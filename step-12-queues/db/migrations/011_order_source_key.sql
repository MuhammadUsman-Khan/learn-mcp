-- Which submission made an order (step 11). submit_draft writes one key per
-- draft, so a retry after a lost reply finds the order instead of adding another.
-- Empty for create_order and imported history. The policy on orders and the
-- app role's rights already cover the column.
ALTER TABLE public.orders ADD COLUMN source_key text CHECK (source_key <> '');
CREATE UNIQUE INDEX orders_source_key ON public.orders (org_id, source_key);
