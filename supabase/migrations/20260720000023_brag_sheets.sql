-- Brag sheets: a self-reflection questionnaire a student fills out so a
-- recommender (a teacher or the counselor) can write a strong letter. Two
-- tables:
--   brag_sheet_templates — counselor/owner-authored custom formats. The
--     built-in templates ship in the client as constants; only *custom* ones
--     live here.
--   brag_sheets — a student's response to a template, saved as a resumable
--     draft and, on submit, exported to the document vault as a PDF.
--
-- Both sit under the `planning` module (same as recommenders). Advisors
-- (counselors) get `comment` on planning, so authoring a *format* is gated on
-- can_comment — that lets a counselor build one. A student's *response* is
-- gated on can_edit, so only the student (owner) fills their own. Reads are
-- can_view, so the whole team — including the recommender — can see them.

-- ---------- custom brag-sheet formats (counselor/owner authored) ----------
create table public.brag_sheet_templates (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  name text not null,
  target text not null default '',            -- who it's for, e.g. "Any teacher"
  description text not null default '',
  fields jsonb not null default '[]'::jsonb,  -- [{id,label,help,type}]
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index brag_sheet_templates_workspace_idx
  on public.brag_sheet_templates (workspace_id, created_at);

alter table public.brag_sheet_templates enable row level security;

create policy "brag_templates_select" on public.brag_sheet_templates for select
  using (can_view(workspace_id, 'planning'));
-- Authoring a format is a contributor action: advisors (counselors) have
-- `comment` on planning, so gate on can_comment, not can_edit. The
-- created_by = auth.uid() check stops a caller attributing a row to someone else.
create policy "brag_templates_insert" on public.brag_sheet_templates for insert
  with check (can_comment(workspace_id, 'planning') and created_by = auth.uid());
create policy "brag_templates_update" on public.brag_sheet_templates for update
  using (created_by = auth.uid() or can_edit(workspace_id, 'planning'))
  with check (created_by = auth.uid() or can_edit(workspace_id, 'planning'));
create policy "brag_templates_delete" on public.brag_sheet_templates for delete
  using (created_by = auth.uid() or can_edit(workspace_id, 'planning'));

-- A self-ownership disjunct on UPDATE means we must pin the tenant + author so a
-- row can't be relocated into another workspace or re-attributed (SECURITY.md,
-- the cross-tenant relocation class).
create or replace function public.prevent_brag_template_rehome()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.workspace_id <> old.workspace_id then
    raise exception 'immutable_workspace';
  end if;
  if new.created_by is distinct from old.created_by then
    raise exception 'immutable_author';
  end if;
  return new;
end;
$$;

create trigger brag_templates_no_rehome
  before update on public.brag_sheet_templates
  for each row execute function public.prevent_brag_template_rehome();

create trigger set_updated_at before update on public.brag_sheet_templates
  for each row execute function public.set_updated_at();

-- ---------- a student's brag-sheet response ----------
create table public.brag_sheets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  template_key text,                              -- built-in key, or null for a custom template
  template_id uuid references public.brag_sheet_templates (id) on delete set null,
  title text not null default 'Brag sheet',
  target text not null default '',
  recommender text not null default '',           -- optional: who it's for
  fields jsonb not null default '[]'::jsonb,       -- snapshot of the template fields
  answers jsonb not null default '{}'::jsonb,      -- { fieldId: answer text }
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  document_id uuid references public.documents (id) on delete set null,
  created_by uuid references auth.users (id) on delete set null,
  submitted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index brag_sheets_workspace_idx
  on public.brag_sheets (workspace_id, created_at desc);

alter table public.brag_sheets enable row level security;

-- The student fills their own sheet (owner = edit on planning); the whole team
-- can read it — that's the point, the recommender needs it.
create policy "brag_sheets_select" on public.brag_sheets for select
  using (can_view(workspace_id, 'planning'));
create policy "brag_sheets_insert" on public.brag_sheets for insert
  with check (can_edit(workspace_id, 'planning'));
create policy "brag_sheets_update" on public.brag_sheets for update
  using (can_edit(workspace_id, 'planning'))
  with check (can_edit(workspace_id, 'planning'));
create policy "brag_sheets_delete" on public.brag_sheets for delete
  using (can_edit(workspace_id, 'planning'));

create trigger set_updated_at before update on public.brag_sheets
  for each row execute function public.set_updated_at();

-- Realtime: register both tables so the schema-wide postgres_changes channel
-- emits their changes (the client bumps a per-table version counter).
alter publication supabase_realtime add table
  public.brag_sheet_templates,
  public.brag_sheets;
