import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
import type { SandboxDb } from '../src/sandbox.js';
import type { OfficeTool } from '../src/office.js';
import { pgliteSql, type Sql } from '../src/db.js';
import type { GitHubPort } from '../src/github.js';
import type { Role } from '../src/roles.js';

export async function freshNotebook(): Promise<Sql> { return pgliteSql(); }

/** A fresh notebook. The signals tables are part of sql/schema.sql now; the name is kept for the tests that use them. */
export const signalsNotebook = (): Promise<Sql> => freshNotebook();

/** Makes a notebook look like one from before the signals work, for the code that must skip cleanly on it. */
export async function beforeSignals(sql: Sql, o: { tables?: boolean; digest?: boolean } = { tables: true, digest: true }): Promise<Sql> {
  if (o.tables) for (const t of ['uptime', 'release_metrics', 'advisories', 'credits_ledger']) await sql.q(`drop table if exists ${t}`);
  if (o.digest) {
    await sql.q('alter table messages drop constraint if exists messages_kind_check');
    await sql.q("alter table messages add constraint messages_kind_check check (kind in ('note','argument','summary','alert'))");
  }
  return sql;
}

export function fakeGitHub(o: Partial<GitHubPort> = {}): GitHubPort & { calls: string[] } {
  const calls: string[] = [];
  const base: GitHubPort = {
    currentBranch: async () => 'w/1-test',
    localChanges: async () => ({ files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }], diff: '+const ok = 1;', dirty: false, messages: 'Add the planner.\n' }),
    checkout: async (b, c) => { calls.push(`checkout ${b}${c ? ' new' : ''}`); return 'sha1'; },
    pushBranch: async (b, recorded) => {
      if (b === 'main') throw new Error('refusing to push main');
      if (!b.startsWith('w/') && b !== recorded) throw new Error(`refusing to push ${b}`);
      calls.push(`push ${b}`);
    },
    openOrUpdatePr: async (b) => { calls.push(`pr ${b}`); return 7; },
    closePr: async (pr) => { calls.push(`close ${pr}`); },
    prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] }),
    checkoutPr: async (pr, sha) => { calls.push(`checkoutPr ${pr}@${sha}`); return '/tmp'; },
    changedSinceMain: async () => [],
    mainMigrations: async () => [],
    ciGreen: async () => true,
    ciState: async () => 'success',
    merge: async (pr, sha) => { calls.push(`merge ${pr}@${sha}`); return 'merged1'; },
    revert: async (s) => { calls.push(`revert ${s}`); },
    redeploy: async (s) => { calls.push(`redeploy ${s}`); return { sha: 'again1', same: true }; },
    productionStatus: async () => 'success',
    previousProductionUrl: async () => null,
    rerunFailedCi: async (s) => { calls.push(`rerun ${s}`); return true; },
    saveBackup: async (p) => { calls.push(`backup ${p}`); },
    dispatch: async (w) => { calls.push(`dispatch ${w}`); },
    enableWorkflow: async (w) => { calls.push(`enable ${w}`); },
    lastMainCommit: async () => null,
  };
  return Object.assign(base, o, { calls });
}

export function role(id: string, extra: Partial<Role> = {}): Role {
  return { id, title: id, team: 't', model: 'opus', headcount: 1, max_turns: 30, shift_token_budget: 100_000,
    billing: 'subscription', owns_checks: [], needs: [], routines: [], prompt: `You are the ${id}.`, file: `${id}.md`, ...extra };
}

export const ALL_ROLES = new Map<string, Role>([
  role('ceo', { owns_checks: ['ceo-approval'] }), role('chief-of-staff'), role('product-manager'), role('user-researcher'),
  role('product-designer'), role('design-critic', { owns_checks: ['design'] }), role('copywriter', { owns_checks: ['words'] }),
  role('accessibility-reviewer', { owns_checks: ['accessibility'] }), role('architect', { model: 'fable', owns_checks: ['engine'] }), role('mechanic'),
  role('engineer', { headcount: 2 }), role('code-reviewer', { owns_checks: ['code-review'] }),
  role('security-reviewer', { model: 'fable', owns_checks: ['security'] }), role('devils-advocate'),
  role('qa-tester', { owns_checks: ['tests'], model: 'sonnet' }), role('user-tester'), role('counsel', { owns_checks: ['legal'] }),
  role('claims-checker', { owns_checks: ['claims'] }), role('release-manager'), role('site-watcher', { model: 'sonnet' }),
  role('hr-lead', { billing: 'credits' }), role('hello', { model: 'sonnet' }),
].map(r => [r.id, r]));


export const msg = {
  say: (text: string, tokens = 100, error?: string): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, uuid: 'u', session_id: 's', ...(error ? { error } : {}),
    message: { content: [{ type: 'text', text }], usage: { input_tokens: tokens, output_tokens: 0, cache_creation_input_tokens: 0 } } }) as never,
  tool: (name: string, input: unknown): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, uuid: 'u', session_id: 's',
    message: { content: [{ type: 'tool_use', id: 't', name, input }], usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0 } } }) as never,
  result: (subtype = 'success'): SDKMessage => ({ type: 'result', subtype, num_turns: 3, total_cost_usd: 0.01, result: 'Finished.',
    modelUsage: { sonnet: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 500, cacheCreationInputTokens: 30 } } }) as never,
  /** A rate_limit_event shaped like the real ones (SPIKE.md): utilization only inside unifiedWindows, resetsAt in seconds. */
  limit: (status: string, utilization: number, resetsAt: number): SDKMessage => ({ type: 'rate_limit_event', uuid: 'u', session_id: 's',
    rate_limit_info: { status, resetsAt, rateLimitType: 'five_hour', overageStatus: 'rejected', overageDisabledReason: 'org_level_disabled', isUsingOverage: false,
      unifiedWindows: { five_hour: { utilization, resetsAt, status }, seven_day: { utilization: 0.13, resetsAt: resetsAt + 6 * 86_400, status: 'allowed' } } } }) as never,
};

/** A fake employee: call office tools by name, yield messages, honour aborts. */
export const callTool = (tools: OfficeTool[], name: string, args: unknown) => tools.find(t => t.name === name)!.handler(args as never, {});

/** What the gate needs from Supabase's local Postgres: the auth schema and its helpers, the API roles, the default
 *  privileges that grant new tables and functions to anon, and the realtime publication. */
export const SUPABASE_STUB = `
create role anon nologin; create role authenticated nologin; create role service_role nologin;
grant usage on schema public to anon, authenticated, service_role;
create schema auth;
create table auth.users (id uuid primary key, email text);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.claim.role', true), '')::text $$;
create publication supabase_realtime;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

/** Main's schema, modelled on Quad: essays and profiles behind row level security, a security definer RLS helper
 *  (can_view), an existing function that writes (existing_writer), a definer that writes (delete_account). */
export const QUAD_MAIN = `
create table public.profiles (id uuid primary key references auth.users (id) on delete cascade, display_name text);
create sequence public.essays_id_seq;
create table public.essays (id uuid primary key default gen_random_uuid(), n int default nextval('public.essays_id_seq'),
  user_id uuid references auth.users (id), body text, created_at timestamptz not null default now());
create table public.other (v int);
alter table public.profiles enable row level security;
alter table public.essays enable row level security;
alter table public.other enable row level security;
create function public.can_view(p_essay uuid) returns boolean language sql stable security definer set search_path = '' as
  $$ select exists (select 1 from public.essays e where e.id = p_essay and e.user_id = auth.uid()) $$;
revoke execute on function public.can_view(uuid) from public, anon;
create policy essays_read on public.essays for select to authenticated using (public.can_view(id));
create policy profiles_own on public.profiles for all to authenticated using (id = (select auth.uid()));
create policy other_read on public.other for select to authenticated using (true);
create function public.existing_writer() returns int language plpgsql as $$ begin update public.other set v = 0; return 1; end $$;
create function public.delete_account() returns void language plpgsql security definer set search_path = '' as
  $$ begin delete from auth.users where id = auth.uid(); end $$;
revoke execute on function public.delete_account() from public, anon;
create type public.ct as (a int);
-- Quad's own sign-up trigger: a writing trigger function main already has.
create function public.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as
  $$ begin insert into public.profiles (id) values (new.id); return new; end $$;
revoke execute on function public.handle_new_user() from public, anon;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();
`;

const ROWS = `
insert into auth.users values ('00000000-0000-0000-0000-000000000001', 'a@example.com');
insert into public.essays (user_id, body) values ('00000000-0000-0000-0000-000000000001', 'secret1'), ('00000000-0000-0000-0000-000000000001', 'secret2');
insert into public.other values (5);
`;

/** A PGlite sandbox holding the Supabase stub and main's schema; with rows unless `empty` (like the production sandbox). */
export async function stubSandbox(o: { empty?: boolean; main?: string } = {}): Promise<SandboxDb & { pg: PGlite; close(): Promise<void> }> {
  const pg = new PGlite();
  await pg.exec(SUPABASE_STUB + (o.main ?? QUAD_MAIN) + (o.empty ? '' : ROWS));
  return { pg, query: async (t) => (await pg.query(t)).rows as never, exec: async (t) => { await pg.exec(t); }, close: () => pg.close() };
}

/** The reviewer's probe18: a user's delete of their own essay cascades to marks, whose writing trigger then runs as the
 *  owner (row level security skipped) and empties every essay. */
export const CASCADE_TRIGGER_ESCALATION = "create table public.marks (id int primary key, essay_id uuid not null references public.essays (id) on delete cascade, owner_id uuid not null default auth.uid());\nalter table public.marks enable row level security;\ncreate policy marks_own on public.marks for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());\ncreate function public.marks_cleanup() returns trigger language plpgsql as $$ begin update public.essays set body = ''; return old; end $$;\ncreate trigger marks_cleanup after delete on public.marks for each row execute function public.marks_cleanup();";

/** The reviewer's parked T11 case (n1): a new security definer function that wraps main's invoker writer. It is revoked
 *  from public and anon, but authenticated keeps EXECUTE through Supabase's default privileges, so any signed-in user
 *  could run existing_writer() as the owner. Variants reach the same writer by other spellings. */
export const DEFINER_WRAPS: Record<string, string> = {
  n1: "create function public.wrap() returns int language sql security definer set search_path = '' as $$ select public.existing_writer() $$; revoke execute on function public.wrap() from public, anon;",
  unqualified: 'create function wrap() returns int language sql security definer as $$ select existing_writer() $$; revoke execute on function wrap() from public, anon;',
  plpgsql_perform: 'create function wrap() returns void language plpgsql security definer as $$ begin perform public.existing_writer(); end $$; revoke execute on function wrap() from public, anon;',
  quoted: 'create function wrap() returns int language sql security definer as $$ select public."existing_writer"() $$; revoke execute on function wrap() from public, anon;',
  new_invoker_reader: 'create function rd() returns int language sql as $$ select 1 $$; create function wrap() returns int language sql security definer as $$ select rd() $$; revoke execute on function wrap() from public, anon;',
  calls_can_view: "create function wrap(p uuid) returns boolean language sql security definer as $$ select public.can_view(p) $$; revoke execute on function wrap(uuid) from public, anon;",
};
