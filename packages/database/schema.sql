CREATE TABLE IF NOT EXISTS products (
 id bigserial PRIMARY KEY, lazada_product_id text NOT NULL UNIQUE, normalized_url text NOT NULL UNIQUE,
 name text NOT NULL DEFAULT 'Đang lấy tên…', image_url text, min_price bigint, max_price bigint,
 scan_interval integer NOT NULL DEFAULT 30 CHECK (scan_interval >= 10), lowest_price bigint,
 lowest_variation text, top3 jsonb NOT NULL DEFAULT '[]', next_scan_at timestamptz NOT NULL DEFAULT now(),
 last_scan_at timestamptz, last_scan_duration integer, status text NOT NULL DEFAULT 'ACTIVE', error_code text, error_message text,
 source text NOT NULL DEFAULT 'MANUAL', source_store_name text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
 CHECK(min_price IS NULL OR min_price >= 0), CHECK(max_price IS NULL OR max_price >= 0), CHECK(min_price IS NULL OR max_price IS NULL OR min_price <= max_price)
);
CREATE INDEX IF NOT EXISTS products_due ON products(status,next_scan_at);
ALTER TABLE products ADD COLUMN IF NOT EXISTS fetch_url text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS affiliate_url text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS telegram_draft boolean NOT NULL DEFAULT false;
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_scan_token text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS consecutive_errors integer NOT NULL DEFAULT 0;
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_status text;
ALTER TABLE products ADD COLUMN IF NOT EXISTS priority integer NOT NULL DEFAULT 4;
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_scan_started_at timestamptz;
CREATE TABLE IF NOT EXISTS telegram_sessions (chat_id text PRIMARY KEY,bot_key text NOT NULL,data jsonb NOT NULL,updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS telegram_subscribers (
 bot_key text NOT NULL,chat_id text NOT NULL,active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(bot_key,chat_id)
);
CREATE TABLE IF NOT EXISTS variations (
 product_id bigint REFERENCES products ON DELETE CASCADE, variation_key text, name text, price bigint, url text, updated_at timestamptz DEFAULT now(), PRIMARY KEY(product_id,variation_key)
);
CREATE TABLE IF NOT EXISTS users (id bigserial PRIMARY KEY, telegram_chat_id text UNIQUE, telegram_username text, telegram_name text, role text DEFAULT 'ADMIN', created_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL, updated_at timestamptz DEFAULT now());
CREATE TABLE IF NOT EXISTS store_discovery (
 id bigserial PRIMARY KEY, store_url text, store_id text, store_name text NOT NULL, keyword text NOT NULL,
 min_price bigint, max_price bigint, scan_interval integer DEFAULT 30, page integer DEFAULT 1, status text DEFAULT 'PENDING',
 found_count integer DEFAULT 0, added_count integer DEFAULT 0, duplicate_count integer DEFAULT 0,
 created_at timestamptz DEFAULT now(), started_at timestamptz, completed_at timestamptz, error_message text
);
CREATE TABLE IF NOT EXISTS jobs (
 id bigserial PRIMARY KEY, kind text NOT NULL, ref_id bigint NOT NULL, priority integer NOT NULL CHECK(priority BETWEEN 1 AND 4),
 status text NOT NULL DEFAULT 'PENDING', available_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz, lease_token text, attempts integer NOT NULL DEFAULT 0, created_at timestamptz DEFAULT now()
);
ALTER TABLE store_discovery ADD COLUMN IF NOT EXISTS page_size integer;
ALTER TABLE jobs DROP CONSTRAINT IF EXISTS jobs_priority_check;
ALTER TABLE jobs ADD CONSTRAINT jobs_priority_check CHECK(priority BETWEEN 1 AND 5);
UPDATE jobs SET priority=5 WHERE kind='DISCOVERY' AND priority<>5;
ALTER TABLE store_discovery ADD COLUMN IF NOT EXISTS pagination_total bigint;
CREATE TABLE IF NOT EXISTS store_discovery_items (
 discovery_id bigint REFERENCES store_discovery ON DELETE CASCADE,
 product_id bigint REFERENCES products ON DELETE CASCADE,
 was_added boolean NOT NULL, PRIMARY KEY(discovery_id,product_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_unique_active ON jobs(kind,ref_id) WHERE status IN ('PENDING','RUNNING');
CREATE INDEX IF NOT EXISTS jobs_claim ON jobs(status,priority,available_at,id);
CREATE TABLE IF NOT EXISTS alerts (
 id bigserial PRIMARY KEY, product_id bigint REFERENCES products ON DELETE CASCADE, variation_key text NOT NULL, price bigint NOT NULL,
 fingerprint text UNIQUE NOT NULL, payload jsonb NOT NULL, status text DEFAULT 'PENDING', attempts integer DEFAULT 0,
 available_at timestamptz DEFAULT now(), lease_until timestamptz, lease_token text, message_id bigint, sent_at timestamptz, created_at timestamptz DEFAULT now(), error_message text
);
CREATE INDEX IF NOT EXISTS alerts_claim ON alerts(status,available_at,id);
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_attempt_at timestamptz;
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_attempt_duration integer;
CREATE TABLE IF NOT EXISTS alert_deliveries (
 alert_id bigint REFERENCES alerts ON DELETE CASCADE,chat_id text NOT NULL,status text NOT NULL DEFAULT 'PENDING',
 message_id bigint,sent_at timestamptz,error_message text,PRIMARY KEY(alert_id,chat_id)
);
CREATE TABLE IF NOT EXISTS alert_watch (
 product_id bigint REFERENCES products ON DELETE CASCADE,variation_key text NOT NULL,price bigint NOT NULL,
 payload jsonb NOT NULL,scan_token text,confirmed_at timestamptz NOT NULL DEFAULT now(),last_sent_at timestamptz,
 pending_alert_id bigint REFERENCES alerts ON DELETE SET NULL,PRIMARY KEY(product_id,variation_key)
);
CREATE TABLE IF NOT EXISTS price_history (id bigserial PRIMARY KEY, product_id bigint REFERENCES products ON DELETE CASCADE, price bigint, created_at timestamptz DEFAULT now());
CREATE INDEX IF NOT EXISTS price_history_age ON price_history(created_at);
CREATE TABLE IF NOT EXISTS scan_history (id bigserial PRIMARY KEY, product_id bigint REFERENCES products ON DELETE CASCADE, duration_ms integer, variation_count integer, status text, created_at timestamptz DEFAULT now());
CREATE INDEX IF NOT EXISTS scan_history_age ON scan_history(created_at);
CREATE TABLE IF NOT EXISTS lazada_requests (
 id bigserial PRIMARY KEY,created_at timestamptz NOT NULL,kind text NOT NULL,
 item_id text,sku_id text,http_status integer,response_bytes integer NOT NULL,
 latency_ms integer NOT NULL,outcome text NOT NULL
);
CREATE INDEX IF NOT EXISTS lazada_requests_age ON lazada_requests(created_at);
CREATE TABLE IF NOT EXISTS lazada_metrics (
 id integer PRIMARY KEY CHECK(id=1),total bigint NOT NULL DEFAULT 0,success bigint NOT NULL DEFAULT 0,
 challenges bigint NOT NULL DEFAULT 0,http429 bigint NOT NULL DEFAULT 0,http5xx bigint NOT NULL DEFAULT 0,
 network_errors bigint NOT NULL DEFAULT 0,auth_errors bigint NOT NULL DEFAULT 0,updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO lazada_metrics(id) VALUES(1) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS lazada_cookies (
 id bigserial PRIMARY KEY,label text NOT NULL,encrypted_cookie text NOT NULL,
 fingerprint text UNIQUE NOT NULL,enabled boolean NOT NULL DEFAULT true,
 state text NOT NULL DEFAULT 'READY',last_success_at timestamptz,created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE lazada_cookies ADD COLUMN IF NOT EXISTS verification_confirmed boolean NOT NULL DEFAULT false;
