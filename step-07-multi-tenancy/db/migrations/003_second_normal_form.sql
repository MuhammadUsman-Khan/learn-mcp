-- 2NF: every column depends on the whole key. The 1NF key is
-- (org_id, order_no, product_name).
-- Broken by: order_date and the customer_* columns, which depend on the order
-- alone, and category_name, which depends on the product alone.
-- unit_price and quantity depend on both (what was charged on this order), so
-- they stay on the line.

CREATE TABLE staging.orders_2nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  PRIMARY KEY (org_id, order_no)
);

CREATE TABLE staging.products_2nf (
  org_id        text NOT NULL,
  product_name  text NOT NULL,
  category_name text NOT NULL,
  list_price    numeric(12,2) NOT NULL CHECK (list_price >= 0),
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_lines_2nf (
  org_id       text NOT NULL,
  order_no     text NOT NULL,
  product_name text NOT NULL,
  quantity     integer NOT NULL CHECK (quantity > 0),
  unit_price   numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  PRIMARY KEY (org_id, order_no, product_name),
  FOREIGN KEY (org_id, order_no) REFERENCES staging.orders_2nf,
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf
);

-- The primary key makes this fail loudly if one order ever had two versions of
-- its customer details.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_no, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- DISTINCT ON keeps the first row of each group: here, the latest sale, whose
-- price becomes the catalogue price.
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category_name, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_no DESC;

INSERT INTO staging.order_lines_2nf
SELECT org_id, order_no, product_name, quantity, unit_price FROM staging.sales_1nf;
