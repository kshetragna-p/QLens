-- The demo dataset: an online shop. Everything in the "shop" schema can be deleted and
-- rebuilt at any time. Application data lives in the separate "qlens_meta" schema.
--
-- Keys and foreign keys are in constraints.sql, which runs after the rows are loaded.
-- Building each index once over finished data is faster than updating it for every row.
--
-- Money is stored as an integer number of cents: exact, compact, and the same in both
-- databases. Floating point would lose cents.

CREATE TABLE shop.categories (
  id         integer NOT NULL,
  -- NULL for a top-level category such as "Electronics".
  parent_id  integer,
  name       text NOT NULL
);

CREATE TABLE shop.customers (
  id            integer NOT NULL,
  full_name     text NOT NULL,
  email         text NOT NULL,
  city          text NOT NULL,
  country_code  char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  signed_up_at  timestamptz NOT NULL
);

CREATE TABLE shop.products (
  id           integer NOT NULL,
  category_id  integer NOT NULL,
  sku          text NOT NULL,
  name         text NOT NULL,
  price_cents  integer NOT NULL CHECK (price_cents > 0),
  is_active    boolean NOT NULL,
  created_at   timestamptz NOT NULL
);

CREATE TABLE shop.orders (
  id                integer NOT NULL,
  customer_id       integer NOT NULL,
  status            text NOT NULL
                    CHECK (status IN ('pending', 'shipped', 'delivered', 'cancelled', 'returned')),
  -- Where this order went. A copy, because a customer can move later.
  shipping_city     text NOT NULL,
  shipping_country  char(2) NOT NULL,
  -- Equals the sum of the order's items. Stored so that listing orders needs no join.
  total_cents       integer NOT NULL CHECK (total_cents > 0),
  ordered_at        timestamptz NOT NULL
);

CREATE TABLE shop.order_items (
  order_id          integer NOT NULL,
  product_id        integer NOT NULL,
  quantity          integer NOT NULL CHECK (quantity > 0),
  -- The price paid, which can differ from the product's price today.
  unit_price_cents  integer NOT NULL CHECK (unit_price_cents > 0)
);

-- An order can have several payments: a failed attempt, then a successful one.
CREATE TABLE shop.payments (
  id            integer NOT NULL,
  order_id      integer NOT NULL,
  method        text NOT NULL
                CHECK (method IN ('upi', 'credit_card', 'debit_card', 'net_banking', 'wallet', 'cash_on_delivery')),
  status        text NOT NULL CHECK (status IN ('pending', 'captured', 'failed', 'refunded')),
  amount_cents  integer NOT NULL CHECK (amount_cents > 0),
  created_at    timestamptz NOT NULL,
  paid_at       timestamptz,
  -- Money moved exactly when there is a payment time.
  CONSTRAINT payments_paid_at_matches_status
    CHECK ((status IN ('captured', 'refunded')) = (paid_at IS NOT NULL))
);
