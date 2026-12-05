-- Deterministic synthetic data (fixed random seed). Roughly: 50k customers, 5k products,
-- 300k orders, 600k order items. Loads in well under a minute on a laptop.

SELECT setseed(0.42);

INSERT INTO shop.customers (email, full_name, country, created_at)
SELECT 'customer' || g || '@example.test',
       'Customer ' || g,
       (ARRAY['US', 'CA', 'GB', 'DE', 'FR', 'AU', 'JP', 'BR'])[1 + floor(random() * 8)::int],
       timestamptz '2024-01-01 00:00:00+00' + random() * interval '700 days'
  FROM generate_series(1, 50000) AS g;

INSERT INTO shop.products (sku, name, category, unit_price)
SELECT 'SKU-' || lpad(g::text, 6, '0'),
       'Product ' || g,
       (ARRAY['apparel', 'books', 'electronics', 'garden', 'home', 'sports', 'toys'])
           [1 + floor(random() * 7)::int],
       round((5 + random() * 495)::numeric, 2)
  FROM generate_series(1, 5000) AS g;

INSERT INTO shop.inventory (product_id, quantity_on_hand, reorder_level, updated_at)
SELECT id, 50 + floor(random() * 450)::int, 20, timestamptz '2025-12-01 00:00:00+00'
  FROM shop.products;

INSERT INTO shop.orders (customer_id, status, placed_at)
SELECT 1 + floor(random() * 50000)::bigint,
       (ARRAY['pending', 'paid', 'paid', 'shipped', 'shipped', 'delivered', 'delivered',
              'delivered', 'delivered', 'cancelled'])[1 + floor(random() * 10)::int],
       timestamptz '2024-01-01 00:00:00+00' + random() * interval '700 days'
  FROM generate_series(1, 300000);

INSERT INTO shop.order_items (order_id, product_id, quantity, unit_price)
SELECT o.id, p.id, 1 + floor(random() * 4)::int, p.unit_price
  FROM shop.orders AS o
 CROSS JOIN generate_series(1, 3) AS n
  JOIN shop.products AS p
    ON p.id = 1 + ((o.id * 7919 + n * 104729) % 5000)
 WHERE n = 1 OR random() < 0.5;

UPDATE shop.orders AS o
   SET total_amount = t.total
  FROM (SELECT order_id, sum(quantity * unit_price) AS total
          FROM shop.order_items GROUP BY order_id) AS t
 WHERE t.order_id = o.id;

INSERT INTO shop.payments (order_id, method, amount, status, paid_at)
SELECT id,
       (ARRAY['card', 'card', 'card', 'bank_transfer', 'wallet'])[1 + floor(random() * 5)::int],
       total_amount,
       CASE WHEN status = 'paid' THEN 'authorized' ELSE 'captured' END,
       placed_at + random() * interval '10 minutes'
  FROM shop.orders
 WHERE status IN ('paid', 'shipped', 'delivered');

INSERT INTO shop.fulfillments (order_id, carrier, tracking_number, shipped_at, delivered_at)
SELECT id,
       (ARRAY['NorthPost', 'RapidShip', 'BlueLine'])[1 + floor(random() * 3)::int],
       'TRK' || lpad(id::text, 10, '0'),
       placed_at + interval '1 day' + random() * interval '2 days',
       CASE WHEN status = 'delivered'
            THEN placed_at + interval '3 days' + random() * interval '4 days' END
  FROM shop.orders
 WHERE status IN ('shipped', 'delivered');

-- Indexes a real application would have. shop.order_items(product_id) is intentionally
-- left without an index; the query performance scenario builds on that.
CREATE INDEX orders_customer_id_idx ON shop.orders (customer_id);
CREATE INDEX orders_placed_at_idx ON shop.orders (placed_at);
CREATE INDEX order_items_order_id_idx ON shop.order_items (order_id);
CREATE INDEX payments_order_id_idx ON shop.payments (order_id);
CREATE INDEX fulfillments_order_id_idx ON shop.fulfillments (order_id);

ANALYZE;
