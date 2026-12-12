-- Signals from the real world, and the API credits ledger. Run after schema.sql and before supabase.sql (which gives
-- every public table row-level security and the owner's read-only access). Safe to re-run.
-- Only plain statements here, one per `;` at a line end: the tests apply this file statement by statement.

-- One GET of the live site per dispatcher run; rows older than 30 days are trimmed as new ones arrive.
create table if not exists uptime (
  id bigserial primary key,
  at timestamptz not null default now(),
  status int,
  error text,
  ms int not null
);
create index if not exists uptime_at on uptime(at);

-- Numbers per release: one row per commit on main and page, from metrics.yml (bundle sizes are per commit, repeated).
create table if not exists release_metrics (
  sha text not null,
  page text not null,
  at timestamptz not null default now(),
  js_bytes bigint not null,
  css_bytes bigint not null,
  performance real,
  accessibility real,
  best_practices real,
  seo real,
  primary key (sha, page)
);

-- Open advisories from tonight's `npm audit` of the app. An advisory that no longer appears is deleted.
create table if not exists advisories (
  package text not null,
  title text not null,
  severity text not null,
  url text not null default '',
  fixed_in text not null default '',
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  primary key (package, title)
);

-- Every call the engine makes on the API credits, with its cost in dollars.
create table if not exists credits_ledger (
  id bigserial primary key,
  at timestamptz not null default now(),
  day date not null,
  job text not null,
  model text not null,
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  cache_read_tokens bigint not null default 0,
  cache_write_tokens bigint not null default 0,
  cost_usd numeric(12,6) not null default 0,
  stop_reason text
);
create index if not exists credits_ledger_day on credits_ledger(day);
