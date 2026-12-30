-- Essential indexes only. A primary key or UNIQUE constraint cannot work without its index.
--
-- PostgreSQL does NOT create an index for a foreign key. The indexes below are missing on
-- purpose, and database/postgres/scenarios.ts shows a query that each one would help:
--   orders (customer_id)      orders (ordered_at)     orders (customer_id, ordered_at)
--   orders (total_cents)      orders (status)         order_items (product_id)
--   payments (order_id)

ALTER TABLE shop.categories
  ADD PRIMARY KEY (id),
  ADD UNIQUE (name),
  ADD FOREIGN KEY (parent_id) REFERENCES shop.categories (id);

ALTER TABLE shop.customers
  ADD PRIMARY KEY (id),
  ADD UNIQUE (email);

ALTER TABLE shop.products
  ADD PRIMARY KEY (id),
  ADD UNIQUE (sku),
  ADD FOREIGN KEY (category_id) REFERENCES shop.categories (id);

ALTER TABLE shop.orders
  ADD PRIMARY KEY (id),
  ADD FOREIGN KEY (customer_id) REFERENCES shop.customers (id);

-- An item has no meaning without its order, so deleting an order deletes its items.
-- The key starts with order_id, so finding the items of one order is already fast.
ALTER TABLE shop.order_items
  ADD PRIMARY KEY (order_id, product_id),
  ADD FOREIGN KEY (order_id) REFERENCES shop.orders (id) ON DELETE CASCADE,
  ADD FOREIGN KEY (product_id) REFERENCES shop.products (id);

-- No CASCADE here: records of money must not disappear by accident.
ALTER TABLE shop.payments
  ADD PRIMARY KEY (id),
  ADD FOREIGN KEY (order_id) REFERENCES shop.orders (id);
