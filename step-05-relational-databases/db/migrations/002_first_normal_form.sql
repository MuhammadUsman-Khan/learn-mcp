-- 1NF: one value per cell, no repeating groups.
-- Broken by: product_name, category_name, unit_price and quantity in the rows
-- that list several products ("A; B"). Each such row becomes one row per product,
-- and the cells get real types.

CREATE TABLE staging.sales_1nf (
  org_id         text NOT NULL,
  order_no       text NOT NULL,
  order_date     date NOT NULL,
  customer_name  text NOT NULL,
  customer_email text NOT NULL,
  customer_city  text NOT NULL,
  product_name   text NOT NULL,
  category_name  text NOT NULL,
  unit_price     numeric(12,2) NOT NULL CHECK (unit_price >= 0),
  quantity       integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_no, product_name)
);

-- unnest() with several arrays walks them side by side: the first product goes
-- with the first price and the first quantity, and so on.
INSERT INTO staging.sales_1nf
SELECT f.org_id, f.order_no, f.order_date::date, f.customer_name, f.customer_email, f.customer_city,
       item.product_name, item.category_name, item.unit_price::numeric, item.quantity::integer
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, '; '),
  string_to_array(f.category_name, '; '),
  string_to_array(f.unit_price, '; '),
  string_to_array(f.quantity, '; ')
) AS item(product_name, category_name, unit_price, quantity);
