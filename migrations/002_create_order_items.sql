CREATE TABLE order_items (
  order_id uuid NOT NULL REFERENCES orders (id),
  sku text NOT NULL,
  quantity integer NOT NULL,
  unit_price integer NOT NULL
);
