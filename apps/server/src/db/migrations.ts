// Schema. Money is NUMERIC (exact decimal), never float. Quantities are ints.
// Each statement ends with ";" at end of line so the runner can split them.

export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  password_hash text NOT NULL,
  token_version int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE accounts (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cash numeric(18,2) NOT NULL,
  opening_balance numeric(18,2) NOT NULL,
  resets int NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ledger (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount numeric(18,2) NOT NULL,
  balance_after numeric(18,2) NOT NULL,
  kind text NOT NULL,
  description text NOT NULL,
  ref_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ledger_user_idx ON ledger(user_id, id DESC);
CREATE TABLE orders (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  exchange text NOT NULL,
  side text NOT NULL,
  order_type text NOT NULL,
  product text NOT NULL,
  variety text NOT NULL,
  validity text NOT NULL,
  qty int NOT NULL,
  price numeric(18,2) NOT NULL DEFAULT 0,
  trigger_price numeric(18,2) NOT NULL DEFAULT 0,
  status text NOT NULL,
  filled_qty int NOT NULL DEFAULT 0,
  avg_price numeric(18,4) NOT NULL DEFAULT 0,
  blocked numeric(18,2) NOT NULL DEFAULT 0,
  status_message text,
  tag text,
  session_date date NOT NULL,
  gtt_id bigint,
  idempotency_key text,
  placed_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX orders_idem_idx ON orders(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX orders_user_idx ON orders(user_id, id DESC);
CREATE INDEX orders_open_idx ON orders(status) WHERE status IN ('OPEN','TRIGGER_PENDING','AMO');
CREATE TABLE trades (
  id bigserial PRIMARY KEY,
  order_id bigint NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  exchange text NOT NULL,
  side text NOT NULL,
  product text NOT NULL,
  qty int NOT NULL,
  price numeric(18,2) NOT NULL,
  charges numeric(18,2) NOT NULL,
  realized numeric(18,2) NOT NULL DEFAULT 0,
  session_date date NOT NULL,
  executed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX trades_user_idx ON trades(user_id, session_date);
CREATE TABLE positions (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  exchange text NOT NULL,
  product text NOT NULL,
  trade_date date NOT NULL,
  net_qty int NOT NULL DEFAULT 0,
  avg_price numeric(18,4) NOT NULL DEFAULT 0,
  buy_qty int NOT NULL DEFAULT 0,
  buy_value numeric(18,2) NOT NULL DEFAULT 0,
  sell_qty int NOT NULL DEFAULT 0,
  sell_value numeric(18,2) NOT NULL DEFAULT 0,
  realized numeric(18,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, symbol, exchange, product, trade_date)
);
CREATE TABLE holdings (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  exchange text NOT NULL,
  qty int NOT NULL DEFAULT 0,
  avg_price numeric(18,4) NOT NULL DEFAULT 0,
  t1_qty int NOT NULL DEFAULT 0,
  t1_date date,
  realized numeric(18,2) NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, symbol)
);
CREATE TABLE watchlists (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  sort int NOT NULL
);
CREATE TABLE watchlist_items (
  watchlist_id bigint NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  exchange text NOT NULL,
  sort int NOT NULL,
  PRIMARY KEY (watchlist_id, symbol, exchange)
);
CREATE TABLE gtts (
  id bigserial PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  symbol text NOT NULL,
  exchange text NOT NULL,
  type text NOT NULL,
  status text NOT NULL,
  last_price numeric(18,2) NOT NULL,
  legs jsonb NOT NULL,
  triggered_leg int,
  order_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX gtts_active_idx ON gtts(status) WHERE status = 'ACTIVE';
`,
  },
  {
    version: 2,
    sql: `
CREATE TABLE app_secrets (
  name text PRIMARY KEY,
  value text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
`,
  },
];
