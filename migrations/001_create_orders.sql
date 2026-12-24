CREATE TABLE orders (
  id uuid PRIMARY KEY,
  customer_id text NOT NULL,
  discount_percent numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now()
);
