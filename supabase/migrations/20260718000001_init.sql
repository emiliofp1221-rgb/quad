-- ============================================================
-- Quad — initial schema
-- Collaborative college application workspace.
--
-- Permission model:
--   Each workspace member has a role (owner | supporter | advisor | viewer)
--   and optional per-module overrides in workspace_members.perms, e.g.
--   {"essays": "edit", "finance": "none"}. Levels: none < view < comment < edit.
--   Modules: schools, planning, essays, profile, finance, decisions, docs.
--   Role defaults live in default_perm(). All RLS goes through the
--   can_view / can_comment / can_edit helpers (security definer, so
--   workspace_members lookups don't recurse into their own policies).
-- ============================================================

-- ---------- profiles ----------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null,
  email text not null,
  role_hint text check (role_hint in ('student', 'parent', 'counselor', 'mentor', 'other')),
  onboarded boolean not null default false,
  created_at timestamptz not null default now()
);

-- Created automatically on signup.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, name, email)
  values (
    new.id,
    coalesce(nullif(new.raw_user_meta_data ->> 'name', ''), split_part(new.email, '@', 1)),
    new.email
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- workspaces & membership ----------
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  owner_id uuid not null references public.profiles (id) on delete cascade,
  grad_year int,
  created_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  role text not null check (role in ('owner', 'supporter', 'advisor', 'viewer')),
  perms jsonb not null default '{}'::jsonb,
  title text,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index workspace_members_user_idx on public.workspace_members (user_id);

-- ---------- permission helpers ----------
create or replace function public.member_role(ws uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select role from workspace_members
  where workspace_id = ws and user_id = auth.uid();
$$;

create or replace function public.default_perm(r text, module text)
returns text
language sql
immutable
as $$
  select case r
    when 'owner' then 'edit'
    when 'supporter' then case module
      when 'profile' then 'view'
      when 'docs' then 'view'
      else 'comment' end
    when 'advisor' then case module
      when 'finance' then 'none'
      when 'profile' then 'view'
      when 'decisions' then 'view'
      when 'docs' then 'view'
      else 'comment' end
    when 'viewer' then case module
      when 'finance' then 'none'
      when 'docs' then 'none'
      else 'view' end
    else 'none' end;
$$;

create or replace function public.perm_level(ws uuid, module text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  m record;
begin
  select role, perms into m from workspace_members
  where workspace_id = ws and user_id = auth.uid();
  if m is null then
    return 'none';
  end if;
  return coalesce(m.perms ->> module, default_perm(m.role, module));
end;
$$;

create or replace function public.is_member(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from workspace_members
    where workspace_id = ws and user_id = auth.uid()
  );
$$;

create or replace function public.is_owner(ws uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from workspace_members
    where workspace_id = ws and user_id = auth.uid() and role = 'owner'
  );
$$;

create or replace function public.can_view(ws uuid, module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select perm_level(ws, module) in ('view', 'comment', 'edit');
$$;

create or replace function public.can_comment(ws uuid, module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select perm_level(ws, module) in ('comment', 'edit');
$$;

create or replace function public.can_edit(ws uuid, module text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select perm_level(ws, module) = 'edit';
$$;

-- ---------- profiles / workspaces / members RLS ----------
alter table public.profiles enable row level security;

create policy "profiles_select" on public.profiles for select using (
  id = auth.uid()
  or exists (
    select 1 from public.workspace_members a
    join public.workspace_members b on a.workspace_id = b.workspace_id
    where a.user_id = auth.uid() and b.user_id = profiles.id
  )
);

create policy "profiles_update_own" on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

alter table public.workspaces enable row level security;

create policy "workspaces_select" on public.workspaces for select
  using (is_member(id));

create policy "workspaces_insert" on public.workspaces for insert
  with check (owner_id = auth.uid());

create policy "workspaces_update" on public.workspaces for update
  using (is_owner(id)) with check (is_owner(id));

create policy "workspaces_delete" on public.workspaces for delete
  using (is_owner(id));

alter table public.workspace_members enable row level security;

create policy "members_select" on public.workspace_members for select
  using (is_member(workspace_id));

-- The owner bootstraps their own membership row at workspace creation;
-- everyone else joins through the accept_invite() RPC (security definer).
create policy "members_insert_self_owner" on public.workspace_members for insert
  with check (
    user_id = auth.uid()
    and role = 'owner'
    and exists (select 1 from public.workspaces w where w.id = workspace_id and w.owner_id = auth.uid())
  );

create policy "members_update_owner" on public.workspace_members for update
  using (is_owner(workspace_id)) with check (is_owner(workspace_id));

create policy "members_delete" on public.workspace_members for delete
  using (is_owner(workspace_id) or user_id = auth.uid());

-- ---------- invites ----------
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  token text not null unique default encode(gen_random_bytes(16), 'hex'),
  role text not null check (role in ('supporter', 'advisor', 'viewer')),
  label text,
  created_by uuid not null references public.profiles (id) on delete cascade,
  expires_at timestamptz not null default now() + interval '30 days',
  max_uses int not null default 1,
  use_count int not null default 0,
  revoked boolean not null default false,
  created_at timestamptz not null default now()
);

create index invites_workspace_idx on public.invites (workspace_id);

alter table public.invites enable row level security;

create policy "invites_all_owner" on public.invites for all
  using (is_owner(workspace_id)) with check (is_owner(workspace_id));

-- Public info shown on the join page before the invitee has any membership.
create or replace function public.get_invite_info(invite_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  inv record;
begin
  select i.*, w.name as workspace_name, p.name as inviter_name
  into inv
  from invites i
  join workspaces w on w.id = i.workspace_id
  join profiles p on p.id = i.created_by
  where i.token = invite_token;

  if inv is null then
    return jsonb_build_object('valid', false, 'reason', 'not_found');
  end if;
  if inv.revoked then
    return jsonb_build_object('valid', false, 'reason', 'revoked');
  end if;
  if inv.expires_at < now() then
    return jsonb_build_object('valid', false, 'reason', 'expired');
  end if;
  if inv.use_count >= inv.max_uses then
    return jsonb_build_object('valid', false, 'reason', 'used');
  end if;

  return jsonb_build_object(
    'valid', true,
    'workspace_name', inv.workspace_name,
    'inviter_name', inv.inviter_name,
    'role', inv.role
  );
end;
$$;

create or replace function public.accept_invite(invite_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  inv record;
begin
  if auth.uid() is null then
    raise exception 'not_authenticated';
  end if;

  select * into inv from invites where token = invite_token for update;

  if inv is null then
    raise exception 'invite_not_found';
  end if;
  if inv.revoked or inv.expires_at < now() or inv.use_count >= inv.max_uses then
    raise exception 'invite_invalid';
  end if;

  if exists (
    select 1 from workspace_members
    where workspace_id = inv.workspace_id and user_id = auth.uid()
  ) then
    return inv.workspace_id;
  end if;

  insert into workspace_members (workspace_id, user_id, role)
  values (inv.workspace_id, auth.uid(), inv.role);

  update invites set use_count = use_count + 1 where id = inv.id;

  insert into notifications (user_id, workspace_id, actor_id, kind, title)
  select w.owner_id, inv.workspace_id, auth.uid(), 'joined',
         (select name from profiles where id = auth.uid()) || ' joined your workspace'
  from workspaces w where w.id = inv.workspace_id and w.owner_id <> auth.uid();

  return inv.workspace_id;
end;
$$;

-- ---------- schools catalog (global reference data) ----------
create table public.schools_catalog (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  city text,
  state text,
  unitid text,
  acceptance_rate_overall numeric,
  acceptance_rate_ed numeric,
  acceptance_rate_rd numeric,
  acceptance_rate_out_of_state numeric,
  sat_low int,
  sat_high int,
  act_low int,
  act_high int,
  undergrad_population int,
  out_of_state_enrollment_pct numeric,
  cost_in_state numeric,
  cost_out_of_state numeric,
  data_tier text not null check (data_tier in ('deep', 'bulk')),
  updated_at timestamptz not null default now()
);

create unique index schools_catalog_unitid_idx on public.schools_catalog (unitid) where unitid is not null;
create index schools_catalog_name_idx on public.schools_catalog (lower(name) text_pattern_ops);

alter table public.schools_catalog enable row level security;

create policy "catalog_select" on public.schools_catalog for select
  using (auth.role() = 'authenticated');

-- ---------- the workspace school list ----------
create table public.list_schools (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  catalog_id uuid references public.schools_catalog (id),
  name text not null,
  city text,
  state text,
  category text check (category in ('reach', 'target', 'safety')),
  position int not null default 0,
  round text check (round in ('ed', 'ed2', 'ea', 'rea', 'rd', 'rolling')),
  round_date date,
  app_status text not null default 'considering'
    check (app_status in ('considering', 'applying', 'submitted', 'decided')),
  app_platform text,
  notes text not null default '',
  -- stats snapshotted from the catalog at add-time (also editable for custom schools)
  acceptance_rate numeric,
  acceptance_rate_ed numeric,
  acceptance_rate_rd numeric,
  sat_low int,
  sat_high int,
  act_low int,
  act_high int,
  undergrad_population int,
  cost numeric,
  -- finance
  app_fee numeric,
  fee_waived boolean not null default false,
  net_price numeric,
  added_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index list_schools_workspace_idx on public.list_schools (workspace_id, position);

alter table public.list_schools enable row level security;

create policy "list_schools_select" on public.list_schools for select
  using (can_view(workspace_id, 'schools'));
create policy "list_schools_insert" on public.list_schools for insert
  with check (can_edit(workspace_id, 'schools'));
create policy "list_schools_update" on public.list_schools for update
  using (can_edit(workspace_id, 'schools')) with check (can_edit(workspace_id, 'schools'));
create policy "list_schools_delete" on public.list_schools for delete
  using (can_edit(workspace_id, 'schools'));

-- ---------- collaborative school suggestions ----------
create table public.school_suggestions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  catalog_id uuid references public.schools_catalog (id),
  name text not null,
  note text not null default '',
  suggested_by uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'dismissed')),
  created_at timestamptz not null default now()
);

create index school_suggestions_workspace_idx on public.school_suggestions (workspace_id, status);

alter table public.school_suggestions enable row level security;

create policy "suggestions_select" on public.school_suggestions for select
  using (can_view(workspace_id, 'schools'));
create policy "suggestions_insert" on public.school_suggestions for insert
  with check (can_comment(workspace_id, 'schools') and suggested_by = auth.uid());
-- The student (edit level) accepts/dismisses; a suggester may withdraw their own.
create policy "suggestions_update" on public.school_suggestions for update
  using (can_edit(workspace_id, 'schools') or suggested_by = auth.uid())
  with check (can_edit(workspace_id, 'schools') or suggested_by = auth.uid());
create policy "suggestions_delete" on public.school_suggestions for delete
  using (can_edit(workspace_id, 'schools') or suggested_by = auth.uid());

-- ---------- per-school requirement checklists ----------
create table public.requirements (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  list_school_id uuid not null references public.list_schools (id) on delete cascade,
  title text not null,
  type text not null default 'other' check (type in (
    'application', 'essay', 'recommendation', 'transcript', 'testing',
    'portfolio', 'interview', 'fee', 'financial', 'other'
  )),
  status text not null default 'todo' check (status in ('todo', 'in_progress', 'done', 'na')),
  due_date date,
  assigned_to uuid references public.profiles (id) on delete set null,
  essay_id uuid,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index requirements_school_idx on public.requirements (list_school_id, position);
create index requirements_workspace_due_idx on public.requirements (workspace_id, due_date);

alter table public.requirements enable row level security;

create policy "requirements_select" on public.requirements for select
  using (can_view(workspace_id, 'planning'));
create policy "requirements_insert" on public.requirements for insert
  with check (can_edit(workspace_id, 'planning'));
-- Assignees may update items assigned to them (e.g. a parent completing
-- the FAFSA requirement) even without module edit rights.
create policy "requirements_update" on public.requirements for update
  using (can_edit(workspace_id, 'planning') or assigned_to = auth.uid())
  with check (can_edit(workspace_id, 'planning') or assigned_to = auth.uid());
create policy "requirements_delete" on public.requirements for delete
  using (can_edit(workspace_id, 'planning'));

-- ---------- calendar events (beyond requirement due dates) ----------
create table public.events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null,
  date date not null,
  kind text not null default 'other' check (kind in ('deadline', 'test', 'visit', 'aid', 'other')),
  list_school_id uuid references public.list_schools (id) on delete cascade,
  notes text not null default '',
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index events_workspace_date_idx on public.events (workspace_id, date);

alter table public.events enable row level security;

create policy "events_select" on public.events for select
  using (can_view(workspace_id, 'planning'));
create policy "events_insert" on public.events for insert
  with check (can_edit(workspace_id, 'planning'));
create policy "events_update" on public.events for update
  using (can_edit(workspace_id, 'planning')) with check (can_edit(workspace_id, 'planning'));
create policy "events_delete" on public.events for delete
  using (can_edit(workspace_id, 'planning'));

-- ---------- shared task board ----------
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null,
  notes text not null default '',
  assigned_to uuid references public.profiles (id) on delete set null,
  due_date date,
  status text not null default 'todo' check (status in ('todo', 'doing', 'done')),
  list_school_id uuid references public.list_schools (id) on delete set null,
  position int not null default 0,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index tasks_workspace_idx on public.tasks (workspace_id, status, position);

alter table public.tasks enable row level security;

create policy "tasks_select" on public.tasks for select
  using (can_view(workspace_id, 'planning'));
create policy "tasks_insert" on public.tasks for insert
  with check (can_comment(workspace_id, 'planning'));
create policy "tasks_update" on public.tasks for update
  using (can_edit(workspace_id, 'planning') or assigned_to = auth.uid() or created_by = auth.uid())
  with check (can_edit(workspace_id, 'planning') or assigned_to = auth.uid() or created_by = auth.uid());
create policy "tasks_delete" on public.tasks for delete
  using (can_edit(workspace_id, 'planning') or created_by = auth.uid());

-- ---------- essays ----------
create table public.essays (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  title text not null,
  prompt text not null default '',
  word_limit int,
  kind text not null default 'supplement'
    check (kind in ('personal', 'supplement', 'scholarship', 'other')),
  list_school_id uuid references public.list_schools (id) on delete set null,
  status text not null default 'not_started'
    check (status in ('not_started', 'drafting', 'in_review', 'final')),
  content text not null default '',
  last_edited_by uuid references public.profiles (id) on delete set null,
  last_edited_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index essays_workspace_idx on public.essays (workspace_id);

alter table public.essays enable row level security;

create policy "essays_select" on public.essays for select
  using (can_view(workspace_id, 'essays'));
create policy "essays_insert" on public.essays for insert
  with check (can_edit(workspace_id, 'essays'));
create policy "essays_update" on public.essays for update
  using (can_edit(workspace_id, 'essays')) with check (can_edit(workspace_id, 'essays'));
create policy "essays_delete" on public.essays for delete
  using (can_edit(workspace_id, 'essays'));

alter table public.requirements
  add constraint requirements_essay_fk
  foreign key (essay_id) references public.essays (id) on delete set null;

create table public.essay_versions (
  id uuid primary key default gen_random_uuid(),
  essay_id uuid not null references public.essays (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  content text not null,
  word_count int not null default 0,
  saved_by uuid references public.profiles (id) on delete set null,
  label text,
  created_at timestamptz not null default now()
);

create index essay_versions_essay_idx on public.essay_versions (essay_id, created_at desc);

alter table public.essay_versions enable row level security;

create policy "essay_versions_select" on public.essay_versions for select
  using (can_view(workspace_id, 'essays'));
create policy "essay_versions_insert" on public.essay_versions for insert
  with check (can_edit(workspace_id, 'essays'));
create policy "essay_versions_delete" on public.essay_versions for delete
  using (can_edit(workspace_id, 'essays'));

-- "Reviewed" marks: a reviewer signs off on the current state of an essay.
create table public.essay_reviews (
  essay_id uuid not null references public.essays (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (essay_id, user_id)
);

alter table public.essay_reviews enable row level security;

create policy "essay_reviews_select" on public.essay_reviews for select
  using (can_view(workspace_id, 'essays'));
create policy "essay_reviews_insert" on public.essay_reviews for insert
  with check (can_comment(workspace_id, 'essays') and user_id = auth.uid());
create policy "essay_reviews_delete" on public.essay_reviews for delete
  using (user_id = auth.uid());

-- ---------- comments (threaded, any object; inline anchors on essays) ----------
create or replace function public.comment_module(entity text)
returns text
language sql
immutable
as $$
  select case entity
    when 'essay' then 'essays'
    when 'school' then 'schools'
    when 'document' then 'docs'
    when 'scholarship' then 'finance'
    when 'decision' then 'decisions'
    else 'planning' end;
$$;

create table public.comments (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  entity_type text not null check (entity_type in (
    'essay', 'school', 'task', 'requirement', 'event', 'document', 'scholarship', 'decision'
  )),
  entity_id uuid not null,
  parent_id uuid references public.comments (id) on delete cascade,
  author_id uuid not null references public.profiles (id) on delete cascade,
  body text not null,
  kind text not null default 'comment' check (kind in ('comment', 'suggestion')),
  -- inline essay anchor: {"quote": "...", "prefix": "...", "suffix": "..."}
  anchor jsonb,
  -- suggested edit payload: {"original": "...", "replacement": "..."}
  suggestion jsonb,
  status text not null default 'open' check (status in ('open', 'resolved', 'accepted', 'rejected')),
  visibility text not null default 'shared' check (visibility in ('shared', 'private')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index comments_entity_idx on public.comments (entity_type, entity_id, created_at);
create index comments_workspace_idx on public.comments (workspace_id, created_at desc);

alter table public.comments enable row level security;

create policy "comments_select" on public.comments for select
  using (
    can_view(workspace_id, comment_module(entity_type))
    and (visibility = 'shared' or author_id = auth.uid())
  );
create policy "comments_insert" on public.comments for insert
  with check (
    can_comment(workspace_id, comment_module(entity_type))
    and author_id = auth.uid()
  );
-- Authors edit their own; module editors (the student) resolve / accept / reject.
create policy "comments_update" on public.comments for update
  using (author_id = auth.uid() or can_edit(workspace_id, comment_module(entity_type)))
  with check (author_id = auth.uid() or can_edit(workspace_id, comment_module(entity_type)));
create policy "comments_delete" on public.comments for delete
  using (author_id = auth.uid() or can_edit(workspace_id, comment_module(entity_type)));

-- ---------- academic profile (one row per workspace) ----------
create table public.academic_profiles (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  gpa_uw numeric,
  gpa_w numeric,
  class_rank text,
  sat_ebrw int,
  sat_math int,
  act int,
  ap_courses jsonb not null default '[]'::jsonb,
  coursework text not null default '',
  notes text not null default '',
  updated_at timestamptz not null default now()
);

alter table public.academic_profiles enable row level security;

create policy "academic_select" on public.academic_profiles for select
  using (can_view(workspace_id, 'profile'));
create policy "academic_insert" on public.academic_profiles for insert
  with check (can_edit(workspace_id, 'profile'));
create policy "academic_update" on public.academic_profiles for update
  using (can_edit(workspace_id, 'profile')) with check (can_edit(workspace_id, 'profile'));

-- ---------- activities & honors ----------
create table public.activities_entries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  kind text not null default 'activity' check (kind in ('activity', 'honor')),
  title text not null,
  organization text not null default '',
  description text not null default '',
  grades text not null default '',
  hours_per_week numeric,
  weeks_per_year numeric,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index activities_workspace_idx on public.activities_entries (workspace_id, kind, position);

alter table public.activities_entries enable row level security;

create policy "activities_select" on public.activities_entries for select
  using (can_view(workspace_id, 'profile'));
create policy "activities_insert" on public.activities_entries for insert
  with check (can_edit(workspace_id, 'profile'));
create policy "activities_update" on public.activities_entries for update
  using (can_edit(workspace_id, 'profile')) with check (can_edit(workspace_id, 'profile'));
create policy "activities_delete" on public.activities_entries for delete
  using (can_edit(workspace_id, 'profile'));

-- ---------- recommenders ----------
create table public.recommenders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  relationship text not null default '',
  email text,
  status text not null default 'planned' check (status in ('planned', 'asked', 'agreed', 'submitted')),
  school_ids uuid[] not null default '{}',
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index recommenders_workspace_idx on public.recommenders (workspace_id);

alter table public.recommenders enable row level security;

create policy "recommenders_select" on public.recommenders for select
  using (can_view(workspace_id, 'planning'));
create policy "recommenders_insert" on public.recommenders for insert
  with check (can_edit(workspace_id, 'planning'));
create policy "recommenders_update" on public.recommenders for update
  using (can_edit(workspace_id, 'planning')) with check (can_edit(workspace_id, 'planning'));
create policy "recommenders_delete" on public.recommenders for delete
  using (can_edit(workspace_id, 'planning'));

-- ---------- scholarships ----------
create table public.scholarships (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  amount numeric,
  deadline date,
  status text not null default 'found'
    check (status in ('found', 'applying', 'submitted', 'won', 'lost')),
  url text,
  notes text not null default '',
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index scholarships_workspace_idx on public.scholarships (workspace_id);

alter table public.scholarships enable row level security;

create policy "scholarships_select" on public.scholarships for select
  using (can_view(workspace_id, 'finance'));
create policy "scholarships_insert" on public.scholarships for insert
  with check (can_comment(workspace_id, 'finance'));
create policy "scholarships_update" on public.scholarships for update
  using (can_comment(workspace_id, 'finance')) with check (can_comment(workspace_id, 'finance'));
create policy "scholarships_delete" on public.scholarships for delete
  using (can_edit(workspace_id, 'finance') or created_by = auth.uid());

-- ---------- decisions & offers ----------
create table public.decisions (
  list_school_id uuid primary key references public.list_schools (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  outcome text check (outcome in ('accepted', 'waitlisted', 'denied', 'deferred')),
  decided_on date,
  -- offer package (gated to the finance module in the UI)
  aid_grants numeric,
  aid_loans numeric,
  aid_work_study numeric,
  coa numeric,
  deposit_deadline date,
  committed boolean not null default false,
  notes text not null default '',
  updated_at timestamptz not null default now()
);

create index decisions_workspace_idx on public.decisions (workspace_id);

alter table public.decisions enable row level security;

create policy "decisions_select" on public.decisions for select
  using (can_view(workspace_id, 'decisions'));
create policy "decisions_insert" on public.decisions for insert
  with check (can_edit(workspace_id, 'decisions'));
create policy "decisions_update" on public.decisions for update
  using (can_edit(workspace_id, 'decisions')) with check (can_edit(workspace_id, 'decisions'));
create policy "decisions_delete" on public.decisions for delete
  using (can_edit(workspace_id, 'decisions'));

-- ---------- documents vault (metadata; files in storage bucket "vault") ----------
create table public.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  kind text not null default 'other' check (kind in (
    'transcript', 'resume', 'activities', 'test_report', 'financial', 'other'
  )),
  storage_path text,
  url text,
  notes text not null default '',
  uploaded_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create index documents_workspace_idx on public.documents (workspace_id);

alter table public.documents enable row level security;

create policy "documents_select" on public.documents for select
  using (can_view(workspace_id, 'docs'));
create policy "documents_insert" on public.documents for insert
  with check (can_edit(workspace_id, 'docs'));
create policy "documents_update" on public.documents for update
  using (can_edit(workspace_id, 'docs')) with check (can_edit(workspace_id, 'docs'));
create policy "documents_delete" on public.documents for delete
  using (can_edit(workspace_id, 'docs'));

-- ---------- activity feed ----------
create table public.activity (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  verb text not null,
  entity_type text,
  entity_id uuid,
  summary text not null,
  meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index activity_workspace_idx on public.activity (workspace_id, created_at desc);

alter table public.activity enable row level security;

create policy "activity_select" on public.activity for select
  using (is_member(workspace_id));
create policy "activity_insert" on public.activity for insert
  with check (is_member(workspace_id) and actor_id = auth.uid());

-- ---------- notifications ----------
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  actor_id uuid references public.profiles (id) on delete set null,
  kind text not null default 'generic',
  title text not null,
  body text,
  link text,
  read boolean not null default false,
  created_at timestamptz not null default now()
);

create index notifications_user_idx on public.notifications (user_id, read, created_at desc);

alter table public.notifications enable row level security;

create policy "notifications_select" on public.notifications for select
  using (user_id = auth.uid());
create policy "notifications_insert" on public.notifications for insert
  with check (
    actor_id = auth.uid()
    and workspace_id is not null
    and is_member(workspace_id)
    and exists (
      select 1 from public.workspace_members m
      where m.workspace_id = notifications.workspace_id and m.user_id = notifications.user_id
    )
  );
create policy "notifications_update" on public.notifications for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "notifications_delete" on public.notifications for delete
  using (user_id = auth.uid());

-- ---------- updated_at maintenance ----------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'list_schools', 'requirements', 'tasks', 'essays', 'comments',
    'academic_profiles', 'activities_entries', 'recommenders',
    'scholarships', 'decisions'
  ] loop
    execute format(
      'create trigger set_updated_at before update on public.%I
       for each row execute function public.set_updated_at()', t);
  end loop;
end;
$$;

-- ---------- realtime ----------
alter publication supabase_realtime add table
  public.workspace_members,
  public.list_schools,
  public.school_suggestions,
  public.requirements,
  public.events,
  public.tasks,
  public.essays,
  public.essay_versions,
  public.essay_reviews,
  public.comments,
  public.activity,
  public.notifications,
  public.decisions,
  public.scholarships,
  public.recommenders,
  public.activities_entries,
  public.academic_profiles,
  public.documents;

-- ---------- storage: private vault bucket ----------
insert into storage.buckets (id, name, public, file_size_limit)
values ('vault', 'vault', false, 20971520)
on conflict (id) do nothing;

create policy "vault_read" on storage.objects for select
  using (bucket_id = 'vault' and can_view(((storage.foldername(name))[1])::uuid, 'docs'));
create policy "vault_write" on storage.objects for insert
  with check (bucket_id = 'vault' and can_edit(((storage.foldername(name))[1])::uuid, 'docs'));
create policy "vault_delete" on storage.objects for delete
  using (bucket_id = 'vault' and can_edit(((storage.foldername(name))[1])::uuid, 'docs'));

-- ---------- grants ----------
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
grant execute on all functions in schema public to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public
  grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public
  grant execute on functions to anon, authenticated, service_role;
