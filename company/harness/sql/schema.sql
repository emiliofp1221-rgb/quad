create table if not exists settings (
  id int primary key default 1 check (id = 1),
  paused boolean not null default false,
  usage_cap real not null default 0.5,
  max_concurrent int not null default 6,
  daily_token_budget bigint not null default 30000000,
  fable_daily_tokens bigint not null default 1500000,
  auth_mode text not null default 'subscription' check (auth_mode in ('subscription','credits')),
  auth_retry_at timestamptz,
  boost_cap real,
  boost_until timestamptz,
  last_dispatch_at timestamptz,
  db_bytes bigint
);
insert into settings (id) values (1) on conflict do nothing;

create table if not exists employees (
  id text primary key,
  role text not null,
  state text not null default 'off' check (state in ('working','waiting','queued','off')),
  work_item int,
  status_line text not null default '',
  shift_started timestamptz
);

create table if not exists work_items (
  id serial primary key,
  kind text not null check (kind in ('idea','bug','change')),
  title text not null,
  body text not null default '',
  stage text not null check (stage in ('debate','decided','plan','design','build','checks','released','rejected','parked','broken')),
  author text not null,
  owner text,
  size text check (size in ('small','medium','large')),
  needs_design boolean not null default false,
  touches_data boolean not null default false,
  plan text, tech_plan text, design text,
  branch text, pr int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists messages (
  id serial primary key,
  work_item int references work_items(id),
  author text not null,
  kind text not null default 'note' check (kind in ('note','argument','summary','alert')),
  body text not null,
  created_at timestamptz not null default now()
);

create table if not exists reviews (
  id serial primary key,
  work_item int not null references work_items(id),
  check_name text not null,
  reviewer text not null,
  verdict text not null check (verdict in ('pass','block')),
  findings jsonb not null default '[]',
  commit_sha text not null,
  created_at timestamptz not null default now()
);

create table if not exists decisions (
  id serial primary key,
  work_item int references work_items(id),
  decided_by text not null,
  what text not null,
  why text not null,
  created_at timestamptz not null default now()
);

create table if not exists jobs (
  id serial primary key,
  role text not null,
  employee text,
  work_item int references work_items(id),
  kind text not null,
  note text not null default '',
  priority int not null,
  state text not null default 'queued' check (state in ('queued','running','done','failed')),
  attempts int not null default 0,
  not_before timestamptz not null default now(),
  created_at timestamptz not null default now(),
  started_at timestamptz
);
create index if not exists jobs_pick on jobs(state, priority, created_at);

create table if not exists shifts (
  id serial primary key,
  job int not null references jobs(id),
  employee text not null,
  model text not null,
  billing text not null,
  started_at timestamptz not null default now(),
  heartbeat_at timestamptz not null default now(),
  ended_at timestamptz,
  turns int not null default 0,
  tokens jsonb not null default '{}',
  total_tokens bigint not null default 0,
  cost_usd real not null default 0,
  outcome text,
  summary text,
  checked_out_sha text
);

create table if not exists events (
  id bigserial primary key,
  shift int not null references shifts(id),
  employee text not null,
  at timestamptz not null default now(),
  kind text not null,
  tool text, target text, text text
);
create index if not exists events_shift on events(shift, id);
create index if not exists events_at on events(at);

create table if not exists usage (
  window_type text primary key,
  status text not null,
  utilization real,
  resets_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists notebooks (
  employee text primary key,
  body text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists roadmap (
  id int primary key default 1 check (id = 1),
  body text not null default '',
  updated_at timestamptz not null default now()
);
insert into roadmap (id) values (1) on conflict do nothing;

create table if not exists daily_summaries (
  day date not null, employee text not null,
  shifts int not null, tokens bigint not null, tools int not null,
  primary key (day, employee)
);

-- Columns added after the first setup. `add column if not exists` also brings an existing notebook up to date, so
-- this file stays safe to re-run (then re-run supabase.sql, as its header says).
alter table settings add column if not exists shift_util_estimate real not null default 0.05;
alter table settings add column if not exists util_sample jsonb;
-- When each periodic chore of the dispatcher last ran, by name (keep-alive, breaker, sweep).
alter table settings add column if not exists chores jsonb not null default '{}';
-- Why the company paused itself (the breaker); null when the owner paused it or it runs.
alter table settings add column if not exists paused_reason text;
-- I2: a PR head whose migrations reached production while its merge failed; M7 and the revert tool: the merge commit.
alter table work_items add column if not exists applied_sha text;
alter table work_items add column if not exists merged_sha text;
-- I9: releases stop while deploys can't be observed, until one is seen working.
alter table settings add column if not exists releases_paused boolean not null default false;
alter table settings add column if not exists releases_paused_reason text;
-- The debate panel: does the pitch change something people see? True when nobody said (the designer joins).
alter table work_items add column if not exists changes_screens boolean not null default true;
-- What the decision required of the plan (short strings), and the items this one needs released first (item ids).
alter table work_items add column if not exists conditions jsonb not null default '[]';
alter table work_items add column if not exists depends_on jsonb not null default '[]';
-- The builder's three-line look-back, owed since the release: shown in that builder's briefings until posted.
alter table work_items add column if not exists lookback_owed text;
alter table work_items add column if not exists lookback_since timestamptz;
-- PR descriptions: the original summary, then a section per fix round.
alter table work_items add column if not exists change_summary text;
-- One line the owner sets from the dashboard: what he'd like the company to lean towards.
alter table settings add column if not exists owner_focus text not null default '';
