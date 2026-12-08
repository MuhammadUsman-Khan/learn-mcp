-- Who recorded an order, from the verified token. Null for the seeded history.
ALTER TABLE public.orders ADD COLUMN created_by text;

-- list_orders pages newest first on (order_date, order_id) inside one company.
-- This index replaces the narrower one from 004.
CREATE INDEX orders_newest_first ON public.orders (org_id, order_date DESC, order_id DESC);
DROP INDEX public.orders_by_date;
