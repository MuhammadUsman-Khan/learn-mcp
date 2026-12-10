-- Stockroom Inventory: the data model, in third normal form, with row-level
-- security forced on every table.
--
-- Two roles. The owner runs the migrations and seeds. The Worker connects as
-- stockroom_app. The role is made here in SQL, never in the Neon console: a
-- console role joins neon_superuser and gets BYPASSRLS, which skips every policy.
-- It has no password yet (none belongs in git): `npm run db:app-password` sets one.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app'
             AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb))
     OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = 'stockroom_app'::regrole) THEN
    RAISE EXCEPTION 'stockroom_app has more rights than it should. Drop it and run the migrations again.';
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS inventory;

-- 3NF: every fact is stored once. A supplier's terms live on suppliers, a
-- product's reorder rule on products, the price a supplier charges for a
-- product on supplier_products, and the stock level is never stored: it is the
-- sum of the movements (stock_movements), so it cannot disagree with them.
-- Every key starts with org_id and every foreign key carries it, so a row can
-- never point at another company's row.
CREATE TABLE inventory.suppliers (
  org_id          text NOT NULL CHECK (org_id <> ''),
  supplier_id     uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL CHECK (name <> '' AND length(name) <= 120),
  email           text CHECK (length(email) <= 254),
  lead_time_days  integer NOT NULL DEFAULT 7 CHECK (lead_time_days BETWEEN 0 AND 365),
  payment_terms   text NOT NULL DEFAULT 'net 30' CHECK (length(payment_terms) <= 200),
  -- Free text somebody typed: shown to the model only as quoted data.
  notes           text NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
  PRIMARY KEY (org_id, supplier_id),
  UNIQUE (org_id, name)
);

CREATE TABLE inventory.products (
  org_id        text NOT NULL CHECK (org_id <> ''),
  product_id    uuid NOT NULL DEFAULT gen_random_uuid(),
  sku           text NOT NULL CHECK (sku ~ '^[A-Za-z0-9._-]{1,40}$'),
  name          text NOT NULL CHECK (name <> '' AND length(name) <= 120),
  unit          text NOT NULL DEFAULT 'each' CHECK (length(unit) <= 20),
  -- Reorder when on hand plus on order falls to this, and order this many.
  reorder_point integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  reorder_qty   integer NOT NULL DEFAULT 1 CHECK (reorder_qty > 0),
  active        boolean NOT NULL DEFAULT true,
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, sku)
);

CREATE TABLE inventory.supplier_products (
  org_id      text NOT NULL,
  supplier_id uuid NOT NULL,
  product_id  uuid NOT NULL,
  unit_cost   numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  preferred   boolean NOT NULL DEFAULT false,
  PRIMARY KEY (org_id, supplier_id, product_id),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers (org_id, supplier_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id)
);
-- One preferred supplier per product.
CREATE UNIQUE INDEX one_preferred_supplier ON inventory.supplier_products (org_id, product_id) WHERE preferred;

CREATE TABLE inventory.purchase_orders (
  org_id      text NOT NULL,
  po_id       uuid NOT NULL DEFAULT gen_random_uuid(),
  po_no       text NOT NULL CHECK (po_no ~ '^PO-[0-9]{4,}$'),
  supplier_id uuid NOT NULL,
  status      text NOT NULL DEFAULT 'pending_approval'
              CHECK (status IN ('pending_approval', 'approved', 'received', 'cancelled')),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  created_by  text NOT NULL CHECK (created_by <> ''),
  approved_by text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  received_at timestamptz,
  -- Retrying the same request (a draft, a form) never makes a second order.
  source_key  text,
  PRIMARY KEY (org_id, po_id),
  UNIQUE (org_id, po_no),
  UNIQUE (org_id, source_key),
  FOREIGN KEY (org_id, supplier_id) REFERENCES inventory.suppliers (org_id, supplier_id),
  CHECK ((status IN ('approved', 'received')) = (approved_by IS NOT NULL))
);

CREATE TABLE inventory.purchase_order_lines (
  org_id     text NOT NULL,
  po_id      uuid NOT NULL,
  product_id uuid NOT NULL,
  quantity   integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
  unit_cost  numeric(12,2) NOT NULL CHECK (unit_cost >= 0),
  PRIMARY KEY (org_id, po_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES inventory.purchase_orders (org_id, po_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id)
);

-- The ledger. Never updated or deleted: a correction is a new row.
CREATE TABLE inventory.stock_movements (
  org_id      text NOT NULL,
  movement_id uuid NOT NULL DEFAULT gen_random_uuid(),
  product_id  uuid NOT NULL,
  delta       integer NOT NULL CHECK (delta <> 0 AND delta BETWEEN -1000000 AND 1000000),
  reason      text NOT NULL CHECK (reason IN ('received', 'sold', 'adjustment', 'count', 'returned')),
  po_id       uuid,
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by  text NOT NULL CHECK (created_by <> ''),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, movement_id),
  FOREIGN KEY (org_id, product_id) REFERENCES inventory.products (org_id, product_id),
  FOREIGN KEY (org_id, po_id) REFERENCES inventory.purchase_orders (org_id, po_id)
);
CREATE INDEX stock_movements_product ON inventory.stock_movements (org_id, product_id);
-- A delivery is recorded once per product, even if the call is retried.
CREATE UNIQUE INDEX one_receipt_per_po_line ON inventory.stock_movements (org_id, po_id, product_id) WHERE reason = 'received';

GRANT USAGE ON SCHEMA inventory TO stockroom_app;
GRANT SELECT ON inventory.suppliers, inventory.products, inventory.supplier_products,
  inventory.purchase_orders, inventory.purchase_order_lines, inventory.stock_movements TO stockroom_app;
-- Suppliers and products are set up by the operator (npm run db:neon:seed). Tools
-- add movements and purchase orders, and change an order's status columns only.
GRANT INSERT ON inventory.purchase_orders, inventory.purchase_order_lines, inventory.stock_movements TO stockroom_app;
GRANT UPDATE (status, approved_by, approved_at, received_at) ON inventory.purchase_orders TO stockroom_app;

-- Row-level security does not apply to TRUNCATE, so no role keeps that right.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA inventory FROM PUBLIC, stockroom_app, CURRENT_USER;
ALTER DEFAULT PRIVILEGES REVOKE TRUNCATE ON TABLES FROM CURRENT_USER;

-- FORCE applies the policy to the table's owner too. With no company set,
-- current_setting gives NULL (or '' after an earlier transaction), which
-- matches no row: it fails closed.
DO $$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'inventory.suppliers', 'inventory.products', 'inventory.supplier_products', 'inventory.purchase_orders',
    'inventory.purchase_order_lines', 'inventory.stock_movements'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', target);
  END LOOP;
END $$;
