-- Two roles. The owner runs the migrations and seeds. The Worker connects as
-- stockroom_app, which may read business rows and add orders, and nothing else.
--
-- The role is made here in SQL, never in the Neon console: a console role joins
-- neon_superuser and gets BYPASSRLS, which skips every policy below. It has no
-- password yet (none belongs in git): `npm run db:app-password` sets one.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  -- Refuse a role that somebody made another way.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app'
             AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = 'stockroom_app'::regrole) THEN
    RAISE EXCEPTION 'stockroom_app has more rights than it should. Drop it and run the migrations again.';
  END IF;
END $$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_app;
GRANT SELECT ON public.customers, public.categories, public.products,
  public.orders, public.order_items, staging.flat_sales TO stockroom_app;
-- No tool updates or deletes, so the role cannot either.
GRANT INSERT ON public.orders, public.order_items TO stockroom_app;

-- Row-level security does not apply to TRUNCATE, so no role keeps that right,
-- on today's tables or on ones the owner makes later.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM PUBLIC, stockroom_app, CURRENT_USER;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;

-- Every table that holds company rows, including the normalization steps.
-- FORCE applies the policy to the table's owner too. The policy names no role,
-- so it is for all of them. With no company set, current_setting gives NULL (or
-- '' after an earlier transaction), which matches no row: it fails closed.
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'public.customers', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf',
    'staging.order_lines_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', target);
  END LOOP;
END $$;

-- An empty company id must never be stored, or '' would match it.
ALTER TABLE staging.flat_sales ADD CHECK (org_id <> '');
ALTER TABLE staging.sales_1nf ADD CHECK (org_id <> '');
ALTER TABLE staging.orders_2nf ADD CHECK (org_id <> '');
ALTER TABLE staging.products_2nf ADD CHECK (org_id <> '');
ALTER TABLE staging.order_lines_2nf ADD CHECK (org_id <> '');
