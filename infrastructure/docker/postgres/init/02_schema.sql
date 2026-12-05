-- Synthetic e-commerce schema for the LemonDBA demo. All data is generated; none is real.

CREATE SCHEMA shop;

CREATE TABLE shop.customers (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email       text NOT NULL UNIQUE,
    full_name   text NOT NULL,
    country     char(2) NOT NULL,
    created_at  timestamptz NOT NULL
);

CREATE TABLE shop.products (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    sku         text NOT NULL UNIQUE,
    name        text NOT NULL,
    category    text NOT NULL,
    unit_price  numeric(10, 2) NOT NULL CHECK (unit_price >= 0),
    active      boolean NOT NULL DEFAULT true
);

CREATE TABLE shop.inventory (
    product_id        bigint PRIMARY KEY REFERENCES shop.products (id),
    quantity_on_hand  integer NOT NULL CHECK (quantity_on_hand >= 0),
    reorder_level     integer NOT NULL DEFAULT 20,
    updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shop.orders (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id   bigint NOT NULL REFERENCES shop.customers (id),
    status        text NOT NULL CHECK (status IN
                    ('pending', 'paid', 'shipped', 'delivered', 'cancelled')),
    placed_at     timestamptz NOT NULL,
    total_amount  numeric(12, 2) NOT NULL DEFAULT 0
);

CREATE TABLE shop.order_items (
    id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id    bigint NOT NULL REFERENCES shop.orders (id),
    product_id  bigint NOT NULL REFERENCES shop.products (id),
    quantity    integer NOT NULL CHECK (quantity > 0),
    unit_price  numeric(10, 2) NOT NULL
);

CREATE TABLE shop.payments (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id   bigint NOT NULL REFERENCES shop.orders (id),
    method     text NOT NULL CHECK (method IN ('card', 'bank_transfer', 'wallet')),
    amount     numeric(12, 2) NOT NULL,
    status     text NOT NULL CHECK (status IN ('authorized', 'captured', 'refunded', 'failed')),
    paid_at    timestamptz NOT NULL
);

CREATE TABLE shop.fulfillments (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    order_id         bigint NOT NULL REFERENCES shop.orders (id),
    carrier          text NOT NULL,
    tracking_number  text NOT NULL,
    shipped_at       timestamptz NOT NULL,
    delivered_at     timestamptz
);

-- Marker read by the scenario generator before it does anything. It refuses to run
-- against any database that does not carry this exact marker.
CREATE SCHEMA lemondba_demo_meta;
CREATE TABLE lemondba_demo_meta.marker (
    key    text PRIMARY KEY,
    value  text NOT NULL
);
INSERT INTO lemondba_demo_meta.marker VALUES ('environment', 'lemondba-synthetic-demo');
