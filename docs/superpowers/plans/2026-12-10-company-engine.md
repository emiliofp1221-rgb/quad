# Quad Company engine: implementation plan (plan 1 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to carry out this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the locked engine that runs Quad Company: the notebook schema, the dispatcher, the shift runner, the office tools, the usage governor, the safety guards, and the GitHub workflows. The finished engine runs a real shift of a test role end to end.

**Architecture:** A TypeScript package in `company/harness/`. Every 10 minutes a GitHub Actions workflow runs the **dispatcher**. It has no AI. It picks queued jobs from a Postgres "notebook" and starts one `shift` workflow run per job. Each shift runs one employee as a single Claude Agent SDK `query()`, which is its own `claude` process. The briefing is built fresh for each shift. The employee works only through the in-process "office" MCP tools, and PreToolUse hooks block forbidden actions. Everything the engine does goes through two small ports, so the same code runs against real services and against in-memory fakes: `Sql` (Postgres) and `GitHubPort` (the GitHub REST API plus local git).

**Tech stack:** Node 22, TypeScript, `@anthropic-ai/claude-agent-sdk` 0.3.x, `zod` 4, `postgres` (postgres.js) for the live Supabase database, `@electric-sql/pglite` for in-process Postgres in tests and local runs, `picomatch`, `yaml`, `vitest`, `tsx`.

**Spec:** `docs/company/2026-12-10-company-design.md`, plus `company/HANDBOOK.md` for the process the engine enforces. Read both before starting.

**The other plans** (each written once the plan before it has landed):
- Plan 2: the ~20 role files and their prompts.
- Plan 3: the Control-room dashboard.
- Plan 4: setup day with the owner, then the first live week.

## Global constraints

- Node `>=22`. The harness is its own npm package in `company/harness/` with its own `package-lock.json`. Quad's root `package.json` and app build are not touched.
- Model aliases are `fable | opus | sonnet | haiku`. **Only the roles `security-reviewer` and `architect` may use `fable`.** Validation enforces this.
- The usage cap defaults to `0.5`. Fable gets its own daily token cap, `fable_daily_tokens`. At most 6 shifts run at once, and each employee runs at most one shift at a time.
- A shift ends on any of: `end_shift`, `maxTurns`, its token budget, **15 minutes without progress**, or a **5-hour** hard stop.
- The dispatcher reaps any shift that has gone **20 minutes** without a heartbeat.
- The engine and dashboard are locked. No employee may write to these paths, and the release tool refuses any change that touches them: `company/harness/**`, `.github/**`, `dashboard/**`, `company/checks.json`.
- Only the release tool merges. Migrations must be additive. The release tool refuses `drop table`, `drop schema`, `drop column`, `truncate`, and `delete from auth.`
- Role ids the engine refers to (plan 2 must use exactly these): `ceo`, `chief-of-staff`, `product-manager`, `user-researcher`, `product-designer`, `design-critic`, `copywriter`, `accessibility-reviewer`, `architect`, `engineer`, `code-reviewer`, `security-reviewer`, `devils-advocate`, `qa-tester`, `user-tester`, `counsel`, `claims-checker`, `release-manager`, `site-watcher`, `hr-lead`.
- Secrets are never passed to the employee's process except the one Claude auth token. They live only in the harness process environment. The checkout uses `persist-credentials: false`.
- Employees run as a separate Unix user in their own clone; the harness never runs git as itself in an employee's tree; tokens never appear in argv.
- Git commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- The tests never call the real Claude API or GitHub. Only Task 1 (the spike) and Task 17 (the live dry run) use real tokens, and both use tiny prompts.

## File structure

```
company/
  HANDBOOK.md                 (exists)
  checks.json                 which checks a change owes (handbook §6), locked
  roles/hello.md              test role used by the dry run (plan 2 adds the real roles)
  harness/
    package.json, package-lock.json, tsconfig.json, vitest.config.ts
    sql/schema.sql            notebook tables (runs on Supabase and on PGlite)
    sql/supabase.sql          Supabase-only: row security, owner access, realtime
    src/
      types.ts                shared row and config types
      db.ts                   Sql port: postgres.js (live) and PGlite (tests/local)
      roles.ts                load and validate role files; employee ids
      checks.ts               owed checks for a change; check status at a commit
      jobs.ts                 queue helpers: enqueue (deduped), priorities
      governor.ts             usage gate, rate-limit recording, token tallies
      guards.ts               PreToolUse deny rules
      events.ts               SDK messages → events rows, heartbeat
      github.ts               GitHubPort: App token, PRs, merge, revert, deploy status
      isolate.ts              sudo wrapper: runs the employee's claude and git as the worker user
      actions.ts              business logic of every office tool (plain async functions)
      office.ts               wraps actions as SDK MCP tools, with per-role permissions
      briefing.ts             builds the shift's system prompt and first message
      release.ts              the release procedure (migrations, merge, live check, revert)
      shift.ts                runs one shift
      dispatch.ts             reaps, enqueues routines, starts shifts
      nightly.ts              compacts old events, exports backups
      cli.ts                  entry point: dispatch | shift | nightly | seed | enqueue
    test/
      helpers.ts              fresh PGlite notebook, fake GitHub, fake query
      *.test.ts
.github/workflows/
  ci.yml  dispatch.yml  shift.yml  nightly.yml
```

---

### Task 1: Spike, to confirm the assumptions with real Claude (throwaway)

This task answers five questions before any engine code depends on them. **No code from it is kept.** It runs locally on the owner's Mac, where Claude Code is already signed in to his plan.

**Files:**
- Create: `/private/tmp/claude-502/s/432746937348/scratchpad/spike/spike.mjs` (scratch, not in the repo)
- Create: `company/harness/SPIKE.md` (the findings, kept)

- [ ] **Step 1: Set up the scratch folder**

```bash
mkdir -p /private/tmp/claude-502/s/432746937348/scratchpad/spike && cd $_ && npm init -y >/dev/null && npm i @anthropic-ai/claude-agent-sdk zod
```

- [ ] **Step 2: Write the spike script**

```js
// spike.mjs — run: node spike.mjs <model> [codeMode 0|1]
import { query } from '@anthropic-ai/claude-agent-sdk';
const model = process.argv[2] ?? 'sonnet';
const codeMode = process.argv[3] ?? '0';
const env = {
  PATH: process.env.PATH, HOME: process.env.HOME, LANG: 'en_US.UTF-8',
  CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1',
  CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: codeMode,
  SPIKE_CANARY: 'canary-visible',
};
const out = { model, codeMode, rateLimits: [], tools: [], result: null, assistantErrors: [] };
for await (const m of query({
  prompt: 'Run these two shell commands with the Bash tool and report their output exactly: `echo canary=$SPIKE_CANARY` and `env | grep -c -i -E "oauth|anthropic_api" || true`. Then stop.',
  options: { model, env, permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true, maxTurns: 6, persistSession: false },
})) {
  if (m.type === 'rate_limit_event') out.rateLimits.push(m.rate_limit_info);
  if (m.type === 'assistant') {
    if (m.error) out.assistantErrors.push(m.error);
    for (const b of m.message.content) if (b.type === 'tool_use') out.tools.push(b.name);
    out.usage = m.message.usage;
  }
  if (m.type === 'result') out.result = { subtype: m.subtype, cost: m.total_cost_usd, modelUsage: m.modelUsage, text: m.result };
  if (m.type === 'system' && m.subtype === 'init') out.init = { model: m.model, tools: m.tools?.length, apiKeySource: m.apiKeySource };
}
console.log(JSON.stringify(out, null, 2));
```

- [ ] **Step 3: Run it four times and save the output**

```bash
cd /private/tmp/claude-502/s/432746937348/scratchpad/spike
node spike.mjs sonnet 0 > sonnet.json; node spike.mjs opus 0 > opus.json
node spike.mjs fable 0 > fable.json;   node spike.mjs sonnet 1 > codemode.json
```

Expected: each file holds a `result` with `subtype: "success"`.

- [ ] **Step 4: Record the answers in `company/harness/SPIKE.md`**

Write one short paragraph per question, quoting the JSON as evidence:
1. Do the aliases `sonnet`, `opus` and `fable` work as `model`? Check `init.model` in each file. If `fable` fails, record the full model id that works (`claude-fable-5-2`). Task 3's `MODEL_IDS` map then uses the ids instead of the aliases.
2. What does `rate_limit_event.rate_limit_info` contain? Record `rateLimitType`, whether `utilization` runs 0–1 or 0–100, and whether `resetsAt` is in seconds or milliseconds. Task 6's `normUtil` and `resetDate` must match what you find.
3. Did `CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1` hide the auth variables? The second command should print `0`. If it prints anything else, the guards in Task 7 are the only protection, and that belongs in SPIKE.md as a known risk.
4. Did Code Mode change anything headless? Compare the `tools` list and `modelUsage` between `sonnet.json` and `codemode.json`. If Code Mode was active, the tool list shows a code-execution tool. The answer decides the default of the `CODE_MODE` repository variable (Task 15).
5. What does `init.apiKeySource` report, and does `modelUsage` give per-model token counts?

- [ ] **Step 5: Commit the findings**

```bash
cd /Users/Emilio/Quad && git add company/harness/SPIKE.md && git commit -m "Company engine: spike findings

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: Package, Sql port and notebook schema

**Files:**
- Create: `company/harness/package.json`, `tsconfig.json`, `vitest.config.ts`
- Create: `company/harness/sql/schema.sql`
- Create: `company/harness/src/types.ts`, `src/db.ts`
- Create: `company/harness/test/helpers.ts`, `test/db.test.ts`
- Modify: `.gitignore` (add `company/harness/.notebook/`)

**Interfaces:**
- Produces: `Sql` with `q<T>(text, params?) => Promise<T[]>` and `end()`; `openSql(url?)`; `pgliteSql(dir?)`; `freshNotebook(): Promise<Sql>` (test helper); all row types in `types.ts`.

- [ ] **Step 1: Create the package**

`company/harness/package.json`:

```json
{
  "name": "quad-company-harness",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22" },
  "scripts": {
    "test": "vitest run",
    "typecheck": "tsc --noEmit",
    "company": "tsx src/cli.ts"
  }
}
```

```bash
cd company/harness
npm i @anthropic-ai/claude-agent-sdk zod postgres picomatch yaml
npm i -D @electric-sql/pglite typescript tsx vitest @types/node@22 @types/picomatch
```

`company/harness/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2023", "module": "NodeNext", "moduleResolution": "NodeNext",
    "strict": true, "noEmit": true, "skipLibCheck": true, "types": ["node"],
    "resolveJsonModule": true
  },
  "include": ["src", "test"]
}
```

`company/harness/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { testTimeout: 20000, pool: 'forks' } });
```

Add `company/harness/.notebook/` to the root `.gitignore`.

- [ ] **Step 2: Write the schema**

`company/harness/sql/schema.sql`. Every statement is idempotent, because a local PGlite notebook reopens it.

```sql
create table if not exists settings (
  id int primary key default 1 check (id = 1),
  paused boolean not null default false,
  usage_cap real not null default 0.5,
  max_concurrent int not null default 6,
  daily_token_budget bigint not null default 30000000,
  fable_daily_tokens bigint not null default 1500000,
  auth_mode text not null default 'subscription' check (auth_mode in ('subscription','credits')),
  auth_retry_at timestamptz,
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
  stage text not null check (stage in ('debate','decided','plan','design','build','checks','released','rejected','parked')),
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
  summary text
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
```

- [ ] **Step 3: Write the shared types**

`company/harness/src/types.ts`:

```ts
export type ModelAlias = 'fable' | 'opus' | 'sonnet' | 'haiku';
export type Stage = 'debate' | 'decided' | 'plan' | 'design' | 'build' | 'checks' | 'released' | 'rejected' | 'parked';

export interface WorkItem {
  id: number; kind: 'idea' | 'bug' | 'change'; title: string; body: string; stage: Stage;
  author: string; owner: string | null; size: 'small' | 'medium' | 'large' | null;
  needs_design: boolean; touches_data: boolean;
  plan: string | null; tech_plan: string | null; design: string | null;
  branch: string | null; pr: number | null; created_at: Date; updated_at: Date;
}

export interface Finding { where: string; why: string; fix: string; ruling?: 'upheld' | 'narrowed' | 'refuted'; ruling_note?: string }

export interface Review {
  id: number; work_item: number; check_name: string; reviewer: string;
  verdict: 'pass' | 'block'; findings: Finding[]; commit_sha: string; created_at: Date;
}

export interface Job {
  id: number; role: string; employee: string | null; work_item: number | null; kind: string; note: string;
  priority: number; state: 'queued' | 'running' | 'done' | 'failed'; attempts: number;
  not_before: Date; created_at: Date; started_at: Date | null;
}

export interface Settings {
  paused: boolean; usage_cap: number; max_concurrent: number;
  daily_token_budget: number; fable_daily_tokens: number;
  auth_mode: 'subscription' | 'credits'; auth_retry_at: Date | null;
}

export interface ChangedFile { path: string; additions: number; deletions: number }
```

- [ ] **Step 4: Write the failing test**

`company/harness/test/helpers.ts` (it grows in later tasks; this is its first version):

```ts
import { pgliteSql, type Sql } from '../src/db.js';
export async function freshNotebook(): Promise<Sql> { return pgliteSql(); }
```

`company/harness/test/db.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';

describe('notebook', () => {
  it('creates every table with default settings', async () => {
    const sql = await freshNotebook();
    const [s] = await sql.q<{ usage_cap: number; paused: boolean }>('select usage_cap, paused from settings');
    expect(s).toEqual({ usage_cap: 0.5, paused: false });
    const [w] = await sql.q<{ id: number }>(
      "insert into work_items (kind, title, stage, author) values ('idea', 'x', 'debate', 'ceo') returning id");
    expect(w.id).toBe(1);
    const [j] = await sql.q<{ findings: unknown }>(
      "insert into reviews (work_item, check_name, reviewer, verdict, findings, commit_sha) values ($1,'tests','qa-tester','pass',$2::jsonb,'abc') returning findings",
      [1, JSON.stringify([{ where: 'a', why: 'b', fix: 'c' }])]);
    expect(j.findings).toEqual([{ where: 'a', why: 'b', fix: 'c' }]);
    await sql.end();
  });
});
```

- [ ] **Step 5: Run it and confirm it fails**

Run: `cd company/harness && npx vitest run test/db.test.ts`
Expected: FAIL, with the error "Cannot find module '../src/db.js'".

- [ ] **Step 6: Write `db.ts`**

`company/harness/src/db.ts`:

```ts
import postgres from 'postgres';
import { readFile } from 'node:fs/promises';

export interface Sql {
  q<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  end(): Promise<void>;
}

const SCHEMA = new URL('../sql/schema.sql', import.meta.url);

export function pgSql(url: string): Sql {
  const sql = postgres(url, { prepare: false, max: 3, idle_timeout: 20, onnotice: () => {} });
  return {
    q: async (text, params = []) => (await sql.unsafe(text, params as never[])) as never,
    end: () => sql.end(),
  };
}

export async function pgliteSql(dir?: string): Promise<Sql> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dir);
  await db.exec(await readFile(SCHEMA, 'utf8'));
  return {
    q: async (text, params = []) => (await db.query(text, params as never[])).rows as never,
    end: () => db.close(),
  };
}

/** NOTEBOOK_URL is a postgres:// URL (the live Supabase session pooler) or pglite:<dir> for local runs. */
export async function openSql(url = process.env.NOTEBOOK_URL): Promise<Sql> {
  if (!url) throw new Error('NOTEBOOK_URL is not set');
  if (url.startsWith('pglite:')) return pgliteSql(url.slice('pglite:'.length) || undefined);
  return pgSql(url);
}
```

- [ ] **Step 7: Run the test and confirm it passes**

Run: `npx vitest run test/db.test.ts && npx tsc --noEmit`
Expected: PASS, and no type errors.

- [ ] **Step 8: Commit**

```bash
git add company/harness .gitignore && git commit -m "Company engine: package, notebook schema, Sql port

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Role files

**Files:**
- Create: `company/harness/src/roles.ts`
- Create: `company/roles/hello.md`
- Test: `company/harness/test/roles.test.ts`

**Interfaces:**
- Produces: `Role` (frontmatter fields plus `prompt`, `file`); `parseRole(file: string, text: string): Role` (throws an `Error` naming the problem); `loadRoles(dir: string): Promise<{ roles: Map<string, Role>; errors: { file: string; error: string }[] }>`; `employeeIds(role: Role): string[]`; `roleIdOf(employee: string): string`; `modelId(alias: ModelAlias): string`; `FABLE_ROLES`.

- [ ] **Step 1: Write the failing tests**

`company/harness/test/roles.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRole, loadRoles, employeeIds, roleIdOf } from '../src/roles.js';

const file = (front: string, body = 'You are a test.') => `---\n${front}\n---\n${body}\n`;
const base = 'title: Code reviewer\nteam: review-board\nmodel: opus\nmax_turns: 60\nshift_token_budget: 400000';

describe('roles', () => {
  it('parses frontmatter and prompt with defaults', () => {
    const r = parseRole('code-reviewer.md', file(`id: code-reviewer\n${base}\nowns_checks: [code-review]`));
    expect(r).toMatchObject({ id: 'code-reviewer', model: 'opus', headcount: 1, billing: 'subscription', owns_checks: ['code-review'], needs: [], routines: [] });
    expect(r.prompt).toBe('You are a test.');
  });

  it('rejects fable outside the security reviewer and the architect', () => {
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base.replace('opus', 'fable')}`))).toThrow(/fable/);
    expect(parseRole('architect.md', file(`id: architect\n${base.replace('opus', 'fable')}`)).model).toBe('fable');
  });

  it('rejects a bad cadence and a file name that does not match the id', () => {
    expect(() => parseRole('ceo.md', file(`id: ceo\n${base}\nroutines: [{name: daily, every: "sometimes"}]`))).toThrow();
    expect(() => parseRole('other.md', file(`id: ceo\n${base}`))).toThrow(/file name/);
  });

  it('loads a folder, collecting errors instead of throwing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'roles-'));
    await writeFile(join(dir, 'engineer.md'), file(`id: engineer\n${base}\nheadcount: 3`));
    await writeFile(join(dir, 'broken.md'), 'no frontmatter');
    const { roles, errors } = await loadRoles(dir);
    expect([...roles.keys()]).toEqual(['engineer']);
    expect(errors).toHaveLength(1);
    expect(employeeIds(roles.get('engineer')!)).toEqual(['engineer-1', 'engineer-2', 'engineer-3']);
    expect(roleIdOf('engineer-2')).toBe('engineer');
    expect(roleIdOf('ceo')).toBe('ceo');
  });

  it('every role file in the repo is valid', async () => {
    const { errors } = await loadRoles(new URL('../../roles/', import.meta.url).pathname);
    expect(errors).toEqual([]);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/roles.test.ts`
Expected: FAIL, with the error "Cannot find module '../src/roles.js'".

- [ ] **Step 3: Write `roles.ts`**

`company/harness/src/roles.ts`:

```ts
import { z } from 'zod';
import { parse as parseYaml } from 'yaml';
import { readdir, readFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import type { ModelAlias } from './types.js';

export const FABLE_ROLES = ['security-reviewer', 'architect'];
/** Filled from SPIKE.md: aliases if they worked, full ids otherwise. */
export const MODEL_IDS: Record<ModelAlias, string> = { fable: 'fable', opus: 'opus', sonnet: 'sonnet', haiku: 'haiku' };
export const modelId = (a: ModelAlias) => MODEL_IDS[a];

const CADENCE = /^(daily \d{2}:\d{2}|weekly (mon|tue|wed|thu|fri|sat|sun) \d{2}:\d{2}|monthly ([1-9]|1\d|2[0-8]) \d{2}:\d{2})$/;

const Front = z.object({
  id: z.string().regex(/^[a-z][a-z-]*[a-z]$/),
  title: z.string().min(1),
  team: z.string().min(1),
  model: z.enum(['fable', 'opus', 'sonnet', 'haiku']),
  headcount: z.number().int().min(1).max(3).default(1),
  max_concurrent: z.number().int().min(1).max(3).optional(),
  max_turns: z.number().int().min(5).max(300),
  shift_token_budget: z.number().int().min(10_000).max(3_000_000),
  billing: z.enum(['subscription', 'credits']).default('subscription'),
  owns_checks: z.array(z.string()).default([]),
  needs: z.array(z.enum(['browser', 'local-db'])).default([]),
  routines: z.array(z.object({ name: z.string().regex(/^[a-z-]+$/), every: z.string().regex(CADENCE) })).default([]),
}).strict();

export type Role = z.infer<typeof Front> & { prompt: string; file: string };

export function parseRole(file: string, text: string): Role {
  const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`${file}: missing --- frontmatter ---`);
  const front = Front.parse(parseYaml(m[1]));
  if (front.model === 'fable' && !FABLE_ROLES.includes(front.id))
    throw new Error(`${file}: only ${FABLE_ROLES.join(' and ')} may use fable`);
  if (basename(file, '.md') !== front.id) throw new Error(`${file}: file name must be ${front.id}.md`);
  const prompt = m[2].trim();
  if (!prompt) throw new Error(`${file}: empty job description`);
  return { ...front, prompt, file };
}

export async function loadRoles(dir: string) {
  const roles = new Map<string, Role>();
  const errors: { file: string; error: string }[] = [];
  for (const f of (await readdir(dir)).filter(f => f.endsWith('.md')).sort()) {
    try {
      const r = parseRole(f, await readFile(join(dir, f), 'utf8'));
      roles.set(r.id, r);
    } catch (e) {
      errors.push({ file: f, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { roles, errors };
}

export function employeeIds(r: Role): string[] {
  return r.headcount === 1 ? [r.id] : Array.from({ length: r.headcount }, (_, i) => `${r.id}-${i + 1}`);
}

export function roleIdOf(employee: string): string {
  return employee.replace(/-\d+$/, '');
}
```

- [ ] **Step 4: Add the test role**

`company/roles/hello.md`:

```markdown
---
id: hello
title: Hello tester
team: operations
model: sonnet
max_turns: 8
shift_token_budget: 60000
routines: []
---
You exist only to test the company engine. When you start a shift:
1. Call `set_status` with "Saying hello".
2. Call `post` with no work item and the text "Hello from the engine test."
3. Call `end_shift` with the summary "Said hello." and next steps "None."
Do nothing else.
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npx vitest run test/roles.test.ts && npx tsc --noEmit`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add company/harness/src/roles.ts company/harness/test/roles.test.ts company/roles/hello.md
git commit -m "Company engine: role files and validation

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Checks a change owes

**Files:**
- Create: `company/checks.json`
- Create: `company/harness/src/checks.ts`
- Test: `company/harness/test/checks.test.ts`

**Interfaces:**
- Consumes: `ChangedFile`, `Review`, `Finding` from `types.ts`.
- Produces: `ChecksConfig`; `loadChecks(path?: string): Promise<ChecksConfig>`; `owedChecks(files: ChangedFile[], cfg: ChecksConfig): string[]` (sorted); `checkOwner(check: string, cfg): string` (role id); `checkStatus(owed: string[], reviews: Review[], sha: string): Record<string, 'passed' | 'blocked' | 'waiting'>`; `allPassed(status): boolean`; `touchesLocked(files: ChangedFile[]): string[]`; `LOCKED_GLOBS`.

- [ ] **Step 1: Write `company/checks.json`**

```json
{
  "checks": {
    "code-review":   { "owner": "code-reviewer",          "when": ["**/*.{ts,tsx,js,mjs,cjs,sql,css,html,json,toml,yml,yaml}"] },
    "tests":         { "owner": "qa-tester",              "when": ["src/**", "api/**", "supabase/**", "tests/**", "index.html", "public/**", "package.json", "package-lock.json", "vite.config.ts", "playwright.config.ts"] },
    "security":      { "owner": "security-reviewer",      "when": ["api/**", "supabase/**", "src/auth/**", "src/lib/**", "src/app/billing/**", "vercel.json", "package.json", "package-lock.json", "company/**"] },
    "design":        { "owner": "design-critic",          "when": ["src/**/*.tsx", "src/styles/**", "index.html", "public/**"] },
    "accessibility": { "owner": "accessibility-reviewer", "when": ["src/**/*.tsx", "src/styles/**", "index.html"] },
    "words":         { "owner": "copywriter",             "when": ["src/**/*.tsx", "src/lib/*copy*.ts", "src/marketing/**", "index.html"] },
    "legal":         { "owner": "counsel",                "when": ["api/**", "supabase/migrations/**", "src/lib/account.ts", "src/lib/shares.ts", "src/lib/invites.ts", "src/lib/billing*.ts", "src/app/billing/**", "src/marketing/**", "package.json"] },
    "claims":        { "owner": "claims-checker",         "when": ["src/marketing/**", "index.html", "public/manifest.webmanifest"] },
    "ceo-approval":  { "owner": "ceo",                    "when": ["company/**"] }
  },
  "small_lane": {
    "max_files": 3,
    "max_lines": 40,
    "checks": ["code-review", "tests"],
    "risky": ["api/**", "supabase/**", "src/auth/**", "src/lib/**", "src/app/billing/**", "src/marketing/**", "index.html", "vercel.json", "package.json", "package-lock.json", "company/**"]
  }
}
```

- [ ] **Step 2: Write the failing tests**

`company/harness/test/checks.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { loadChecks, owedChecks, checkStatus, allPassed, touchesLocked, checkOwner } from '../src/checks.js';
import type { Review } from '../src/types.js';

const f = (path: string, additions = 5, deletions = 0) => ({ path, additions, deletions });
const rv = (check_name: string, verdict: 'pass' | 'block', commit_sha: string, id = 1, findings: Review['findings'] = []): Review =>
  ({ id, work_item: 1, check_name, reviewer: 'x', verdict, findings, commit_sha, created_at: new Date(id * 1000) });

const cfg = await loadChecks();

describe('checks', () => {

  it('a screen change owes design, accessibility, words, tests and code review', () => {
    const files = Array.from({ length: 4 }, (_, i) => f(`src/app/Page${i}.tsx`));
    expect(owedChecks(files, cfg)).toEqual(['accessibility', 'code-review', 'design', 'tests', 'words']);
  });

  it('a tiny non-risky change takes the small lane', () => {
    expect(owedChecks([f('src/app/PlannerPage.tsx', 10, 2)], cfg)).toEqual(['code-review', 'tests']);
  });

  it('a tiny risky change does not take the small lane', () => {
    expect(owedChecks([f('src/lib/permissions.ts', 2, 1)], cfg)).toEqual(['code-review', 'security', 'tests']);
  });

  it('a migration owes legal and security', () => {
    expect(owedChecks([f('supabase/migrations/20270101_x.sql', 80)], cfg)).toEqual(['code-review', 'legal', 'security', 'tests']);
  });

  it('role changes owe security and the CEO', () => {
    expect(owedChecks([f('company/roles/engineer.md', 50)], cfg)).toEqual(['ceo-approval', 'security']);
    expect(checkOwner('ceo-approval', cfg)).toBe('ceo');
  });

  it('status uses only reviews of the current commit, latest first', () => {
    const reviews = [rv('tests', 'pass', 'old', 1), rv('code-review', 'block', 'new', 2, [{ where: 'a', why: 'b', fix: 'c' }]), rv('code-review', 'pass', 'new', 3)];
    expect(checkStatus(['code-review', 'tests'], reviews, 'new')).toEqual({ 'code-review': 'passed', tests: 'waiting' });
  });

  it('a block whose findings were all refuted counts as passed', () => {
    const reviews = [rv('security', 'block', 's', 1, [{ where: 'a', why: 'b', fix: 'c', ruling: 'refuted' }])];
    const st = checkStatus(['security'], reviews, 's');
    expect(st).toEqual({ security: 'passed' });
    expect(allPassed(st)).toBe(true);
  });

  it('flags changes to locked paths', () => {
    expect(touchesLocked([f('company/harness/src/shift.ts'), f('.github/workflows/ci.yml'), f('src/a.ts')])).toEqual(['company/harness/src/shift.ts', '.github/workflows/ci.yml']);
  });
});
```

- [ ] **Step 3: Run them and confirm they fail**

Run: `npx vitest run test/checks.test.ts`
Expected: FAIL, with the error "Cannot find module '../src/checks.js'".

- [ ] **Step 4: Write `checks.ts`**

`company/harness/src/checks.ts`:

```ts
import picomatch from 'picomatch';
import { readFile } from 'node:fs/promises';
import type { ChangedFile, Review } from './types.js';

export interface ChecksConfig {
  checks: Record<string, { owner: string; when: string[] }>;
  small_lane: { max_files: number; max_lines: number; checks: string[]; risky: string[] };
}

export const LOCKED_GLOBS = ['company/harness/**', '.github/**', 'dashboard/**', 'company/checks.json'];
const DEFAULT_PATH = new URL('../../checks.json', import.meta.url);

export async function loadChecks(path: string | URL = DEFAULT_PATH): Promise<ChecksConfig> {
  return JSON.parse(await readFile(path, 'utf8'));
}

const matches = (globs: string[]) => picomatch(globs, { dot: true });

export function owedChecks(files: ChangedFile[], cfg: ChecksConfig): string[] {
  const owed = new Set<string>();
  for (const [name, c] of Object.entries(cfg.checks)) {
    const m = matches(c.when);
    if (files.some(f => m(f.path))) owed.add(name);
  }
  const lane = cfg.small_lane;
  const risky = matches(lane.risky);
  const lines = files.reduce((n, f) => n + f.additions + f.deletions, 0);
  if (files.length <= lane.max_files && lines <= lane.max_lines && !files.some(f => risky(f.path))) {
    for (const c of [...owed]) if (!lane.checks.includes(c)) owed.delete(c);
  }
  return [...owed].sort();
}

export function checkOwner(check: string, cfg: ChecksConfig): string {
  const c = cfg.checks[check];
  if (!c) throw new Error(`unknown check ${check}`);
  return c.owner;
}

export type CheckState = 'passed' | 'blocked' | 'waiting';

export function checkStatus(owed: string[], reviews: Review[], sha: string): Record<string, CheckState> {
  const out: Record<string, CheckState> = {};
  for (const check of owed) {
    const latest = reviews
      .filter(r => r.check_name === check && r.commit_sha === sha)
      .sort((a, b) => b.id - a.id)[0];
    if (!latest) out[check] = 'waiting';
    else if (latest.verdict === 'pass') out[check] = 'passed';
    else out[check] = latest.findings.length > 0 && latest.findings.every(x => x.ruling === 'refuted') ? 'passed' : 'blocked';
  }
  return out;
}

export const allPassed = (s: Record<string, CheckState>) => Object.values(s).every(v => v === 'passed');

export function touchesLocked(files: ChangedFile[]): string[] {
  const m = matches(LOCKED_GLOBS);
  return files.map(f => f.path).filter(p => m(p));
}
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npx vitest run test/checks.test.ts && npx tsc --noEmit`
Expected: PASS (8 tests).

- [ ] **Step 6: Commit**

```bash
git add company/checks.json company/harness/src/checks.ts company/harness/test/checks.test.ts
git commit -m "Company engine: owed checks and check status

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Job queue helpers

**Files:**
- Create: `company/harness/src/jobs.ts`
- Test: `company/harness/test/jobs.test.ts`

**Interfaces:**
- Consumes: `Sql`, `Job`.
- Produces: `PRIORITY` (`release: 10, check: 20, fix: 30, debate: 40, work: 50, routine: 60`); `enqueue(sql, j: { role: string; kind: string; priority: number; work_item?: number | null; employee?: string | null; note?: string; not_before?: Date }): Promise<number | null>`. It returns the new id, or `null` when an identical job (same role, kind, work item and employee) is already **queued**. A running job doesn't block a new one, so a release can queue its own retry and a reviewer can be re-queued for a newer commit. Also produces `getJob(sql, id): Promise<Job>`.

- [ ] **Step 1: Write the failing test**

`company/harness/test/jobs.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { enqueue, getJob, PRIORITY } from '../src/jobs.js';

describe('jobs', () => {
  it('enqueues and dedupes open jobs', async () => {
    const sql = await freshNotebook();
    const a = await enqueue(sql, { role: 'code-reviewer', kind: 'check:code-review', priority: PRIORITY.check });
    const b = await enqueue(sql, { role: 'code-reviewer', kind: 'check:code-review', priority: PRIORITY.check });
    expect(a).toBe(1);
    expect(b).toBeNull();
    await sql.q("update jobs set state = 'running' where id = 1");
    expect(await enqueue(sql, { role: 'code-reviewer', kind: 'check:code-review', priority: PRIORITY.check })).toBe(2);
    const j = await getJob(sql, 2);
    expect(j).toMatchObject({ role: 'code-reviewer', state: 'queued', employee: null, work_item: null, note: '' });
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run test/jobs.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `jobs.ts`**

`company/harness/src/jobs.ts`:

```ts
import type { Sql } from './db.js';
import type { Job } from './types.js';

/** Lower runs first. Order from the design, section 4.2. */
export const PRIORITY = { release: 10, check: 20, fix: 30, debate: 40, work: 50, routine: 60 } as const;

export async function enqueue(sql: Sql, j: {
  role: string; kind: string; priority: number;
  work_item?: number | null; employee?: string | null; note?: string; not_before?: Date;
}): Promise<number | null> {
  const open = await sql.q(
    `select 1 from jobs where role = $1 and kind = $2 and work_item is not distinct from $3
       and employee is not distinct from $4 and state = 'queued' limit 1`,
    [j.role, j.kind, j.work_item ?? null, j.employee ?? null]);
  if (open.length) return null;
  const [row] = await sql.q<{ id: number }>(
    `insert into jobs (role, kind, priority, work_item, employee, note, not_before)
     values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [j.role, j.kind, j.priority, j.work_item ?? null, j.employee ?? null, j.note ?? '', j.not_before ?? new Date()]);
  return row.id;
}

export async function getJob(sql: Sql, id: number): Promise<Job> {
  const [j] = await sql.q<Job>('select * from jobs where id = $1', [id]);
  if (!j) throw new Error(`job ${id} not found`);
  return j;
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `npx vitest run test/jobs.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add company/harness/src/jobs.ts company/harness/test/jobs.test.ts
git commit -m "Company engine: job queue helpers

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: Usage governor

**Files:**
- Create: `company/harness/src/governor.ts`
- Test: `company/harness/test/governor.test.ts`

**Interfaces:**
- Consumes: `Sql`, `Settings`.
- Produces:
  - `normUtil(u?: number | null): number | null` (turns 0–100 values into 0–1)
  - `resetDate(resetsAt?: number): Date | null` (handles seconds or milliseconds)
  - `gate(now, settings, usage: UsageRow[], today: { total: number; fable: number }): Gate`, where `Gate = { open: boolean; fableOpen: boolean; reason: string; retryAt: Date | null }`
  - `readGate(sql, now): Promise<Gate>`
  - `recordRateLimit(sql, info: SDKRateLimitInfo): Promise<void>`
  - `getSettings(sql): Promise<Settings>`
  - `totalTokens(modelUsage: Record<string, ModelUsage>): number` (input + output + cache writes; cache reads are excluded)

- [ ] **Step 1: Write the failing tests**

`company/harness/test/governor.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { gate, normUtil, resetDate, readGate, recordRateLimit, totalTokens } from '../src/governor.js';

const now = new Date('2027-01-05T12:00:00Z');
const later = new Date('2027-01-05T15:00:00Z');
const settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1000, fable_daily_tokens: 100, auth_mode: 'subscription' as const, auth_retry_at: null };
const row = (window_type: string, status: string, utilization: number | null, resets_at: Date | null = later) => ({ window_type, status, utilization, resets_at });
const none = { total: 0, fable: 0 };

describe('governor', () => {
  it('normalises utilization and reset times', () => {
    expect(normUtil(42)).toBeCloseTo(0.42);
    expect(normUtil(0.42)).toBeCloseTo(0.42);
    expect(normUtil(undefined)).toBeNull();
    expect(resetDate(1_800_000_000)?.toISOString()).toBe('2027-01-15T08:00:00.000Z');
    expect(resetDate(1_800_000_000_000)?.toISOString()).toBe('2027-01-15T08:00:00.000Z');
  });

  it('opens when everything is under the cap', () => {
    expect(gate(now, settings, [row('five_hour', 'allowed', 0.3)], none)).toMatchObject({ open: true, fableOpen: true });
  });

  it('closes at the cap until the window resets', () => {
    const g = gate(now, settings, [row('seven_day', 'allowed', 0.5)], none);
    expect(g).toMatchObject({ open: false, retryAt: later });
    expect(g.reason).toMatch(/seven_day at 50%/);
    expect(gate(new Date('2027-01-05T16:00:00Z'), settings, [row('seven_day', 'allowed', 0.9)], none).open).toBe(true);
  });

  it('closes on warning, rejection, pause and the daily budget', () => {
    expect(gate(now, settings, [row('five_hour', 'allowed_warning', null)], none).open).toBe(false);
    expect(gate(now, settings, [row('five_hour', 'rejected', null)], none).open).toBe(false);
    expect(gate(now, { ...settings, paused: true }, [], none).reason).toMatch(/paused/);
    expect(gate(now, settings, [], { total: 1000, fable: 0 }).open).toBe(false);
  });

  it('closes only fable when fable has used its daily share', () => {
    expect(gate(now, settings, [], { total: 10, fable: 100 })).toMatchObject({ open: true, fableOpen: false });
  });

  it('records rate limits and reads them back with today\'s tokens', async () => {
    const sql = await freshNotebook();
    await recordRateLimit(sql, { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.7, resetsAt: Math.floor(later.getTime() / 1000) });
    await sql.q("insert into work_items (kind,title,stage,author) values ('idea','x','debate','ceo')");
    await sql.q("insert into jobs (role, kind, priority) values ('architect','plan',50)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'architect','fable','subscription',150,$1)", [now]);
    const g = await readGate(sql, now);
    expect(g).toMatchObject({ open: false, fableOpen: false });
  });

  it('counts tokens without cache reads', () => {
    expect(totalTokens({ opus: { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 1000, cacheCreationInputTokens: 20, webSearchRequests: 0, costUSD: 0, contextWindow: 0, maxOutputTokens: 0 } as never })).toBe(35);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/governor.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `governor.ts`**

`company/harness/src/governor.ts`:

```ts
import type { SDKRateLimitInfo, ModelUsage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';
import type { Settings } from './types.js';

export interface UsageRow { window_type: string; status: string; utilization: number | null; resets_at: Date | null }
export interface Gate { open: boolean; fableOpen: boolean; reason: string; retryAt: Date | null }

export const normUtil = (u?: number | null) => (u == null ? null : u > 1 ? u / 100 : u);
export const resetDate = (s?: number) => (s == null ? null : new Date(s > 1e12 ? s : s * 1000));

export function gate(now: Date, s: Settings, usage: UsageRow[], today: { total: number; fable: number }): Gate {
  const closed = (reason: string, retryAt: Date | null = null): Gate => ({ open: false, fableOpen: false, reason, retryAt });
  if (s.paused) return closed('paused by the owner');
  for (const u of usage) {
    if (u.resets_at && u.resets_at <= now) continue;
    const util = normUtil(u.utilization);
    if (u.status === 'rejected') return closed(`${u.window_type} limit reached`, u.resets_at);
    if (u.status === 'allowed_warning') return closed(`${u.window_type} near its limit`, u.resets_at);
    if (util != null && util >= s.usage_cap) return closed(`${u.window_type} at ${Math.round(util * 100)}% (cap ${Math.round(s.usage_cap * 100)}%)`, u.resets_at);
  }
  if (today.total >= s.daily_token_budget) return closed('daily token budget used', nextUtcMidnight(now));
  const fableOpen = today.fable < s.fable_daily_tokens;
  return { open: true, fableOpen, reason: fableOpen ? 'open' : 'open; fable daily share used', retryAt: null };
}

const nextUtcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
const utcMidnight = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

export async function getSettings(sql: Sql): Promise<Settings> {
  const [s] = await sql.q<Settings>('select * from settings where id = 1');
  return { ...s, daily_token_budget: Number(s.daily_token_budget), fable_daily_tokens: Number(s.fable_daily_tokens) };
}

export async function readGate(sql: Sql, now: Date): Promise<Gate> {
  const usage = await sql.q<UsageRow>('select window_type, status, utilization, resets_at from usage');
  const [t] = await sql.q<{ total: string; fable: string }>(
    `select coalesce(sum(total_tokens),0) as total,
            coalesce(sum(total_tokens) filter (where model = 'fable'),0) as fable
       from shifts where started_at >= $1`, [utcMidnight(now)]);
  return gate(now, await getSettings(sql), usage, { total: Number(t.total), fable: Number(t.fable) });
}

export async function recordRateLimit(sql: Sql, info: SDKRateLimitInfo): Promise<void> {
  await sql.q(
    `insert into usage (window_type, status, utilization, resets_at, updated_at) values ($1,$2,$3,$4, now())
     on conflict (window_type) do update set status = excluded.status, utilization = excluded.utilization,
       resets_at = excluded.resets_at, updated_at = now()`,
    [info.rateLimitType ?? 'unknown', info.status, normUtil(info.utilization), resetDate(info.resetsAt)]);
}

export function totalTokens(mu: Record<string, ModelUsage>): number {
  return Object.values(mu).reduce((n, u) => n + u.inputTokens + u.outputTokens + u.cacheCreationInputTokens, 0);
}
```

If SPIKE.md found a different unit for `utilization` or `resetsAt`, change `normUtil` or `resetDate` to match, and update the first test to match too.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run test/governor.test.ts && npx tsc --noEmit`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add company/harness/src/governor.ts company/harness/test/governor.test.ts
git commit -m "Company engine: usage governor

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Safety guards

**Files:**
- Create: `company/harness/src/guards.ts`
- Test: `company/harness/test/guards.test.ts`

**Interfaces:**
- Consumes: `LOCKED_GLOBS` from `checks.ts`.
- Produces: `denyReason(tool: string, input: Record<string, unknown>, cwd: string): string | null`; `guardHooks(cwd: string, onDeny?: (tool: string, reason: string) => void): Options['hooks']`.

- [ ] **Step 1: Write the failing tests**

`company/harness/test/guards.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { denyReason, guardHooks } from '../src/guards.js';

const cwd = '/work/quad';
const bash = (command: string) => denyReason('Bash', { command }, cwd);

describe('guards', () => {
  it('blocks writes to locked paths and outside the checkout', () => {
    expect(denyReason('Edit', { file_path: '/work/quad/company/harness/src/shift.ts' }, cwd)).toMatch(/locked/);
    expect(denyReason('Write', { file_path: '.github/workflows/x.yml' }, cwd)).toMatch(/locked/);
    expect(denyReason('Write', { file_path: '/etc/hosts' }, cwd)).toMatch(/outside/);
    expect(denyReason('Write', { file_path: '/tmp/scratch.txt' }, cwd)).toBeNull();
    expect(denyReason('Edit', { file_path: '/work/quad/src/app/PlannerPage.tsx' }, cwd)).toBeNull();
  });

  it('blocks reading secret files', () => {
    expect(denyReason('Read', { file_path: '/work/quad/.env.production' }, cwd)).toMatch(/secret/);
    expect(denyReason('Read', { file_path: '/proc/12/environ' }, cwd)).toMatch(/secret/);
    expect(denyReason('Read', { file_path: '/work/quad/src/main.tsx' }, cwd)).toBeNull();
  });

  it('blocks dangerous shell commands', () => {
    for (const c of ['gh pr merge 4', 'git push origin main', 'printenv', 'env', 'cat /proc/1/environ',
      'echo $CLAUDE_CODE_OAUTH_TOKEN', 'echo ${NOTEBOOK_URL}', 'npx supabase db push', 'npx supabase link --project-ref x',
      'npx vercel deploy', 'curl https://api.github.com/repos', 'echo x > .github/workflows/a.yml', 'sed -i s/a/b/ company/harness/src/x.ts'])
      expect(bash(c), c).not.toBeNull();
  });

  it('allows ordinary work', () => {
    for (const c of ['npm run build', 'npx playwright test', 'git commit -m "x"', 'git status', 'env FOO=1 npm test',
      'npx supabase start', 'grep -rn foo src', 'cat company/harness/src/shift.ts', 'cat vercel.json'])
      expect(bash(c), c).toBeNull();
  });

  it('returns a deny decision from the hook', async () => {
    const denied: string[] = [];
    const hooks = guardHooks(cwd, (t) => denied.push(t))!;
    const fn = hooks.PreToolUse![0].hooks[0];
    const out = await fn({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh pr merge 1' }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd } as never, 't', { signal: new AbortController().signal });
    expect(out).toMatchObject({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny' } });
    expect(denied).toEqual(['Bash']);
    expect(await fn({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 't', session_id: 's', transcript_path: '', cwd } as never, 't', { signal: new AbortController().signal })).toEqual({});
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/guards.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `guards.ts`**

`company/harness/src/guards.ts`:

```ts
import picomatch from 'picomatch';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Options } from '@anthropic-ai/claude-agent-sdk';
import { LOCKED_GLOBS } from './checks.js';

const locked = picomatch(LOCKED_GLOBS, { dot: true });
const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SECRET_FILE = /(^|\/)\.env(\.|$)|\/proc\/[^/]+\/environ|(^|\/)\.claude\/\.credentials|(^|\/)\.git-credentials$/;
const WRITE_OP = /(>>?|\btee\b|\bcp\b|\bmv\b|\brm\b|\bsed\s+-i\b|\bchmod\b|\btouch\b)/;
const LOCKED_IN_CMD = /(company\/harness\/|\.github\/|dashboard\/|company\/checks\.json)/;

const BASH_DENY: [RegExp, string][] = [
  [/\bgh\s+pr\s+merge\b/, 'Only the release tool can merge.'],
  [/\bgit\s+push\b/, 'Publish your branch with the open_change tool.'],
  [/(^|[;&|]\s*)(printenv|env)\s*($|[;&|])/, 'Reading the environment is not allowed.'],
  [/\/proc\/[^\s/]+\/environ/, 'Reading process environments is not allowed.'],
  [/\$\{?(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY|NOTEBOOK_URL|GH_APP_|SUPABASE_|VERCEL_)/, 'Secrets are off limits.'],
  [/\bsupabase\s+(db\s+push|link)\b|--linked\b/, 'Only the release tool changes the live database.'],
  [/(^|[;&|]\s*)(npx\s+(--yes\s+)?)?vercel(@\S+)?(\s|$)/, 'Only the release tool deploys.'],
  [/\b(curl|wget)\b.*\bapi\.github\.com\b/, 'Use the office tools for GitHub.'],
];

function pathOf(input: Record<string, unknown>): string | null {
  const p = input.file_path ?? input.notebook_path ?? input.path;
  return typeof p === 'string' ? p : null;
}

/** Text after the first write-like operator, so `cat company/harness/x` passes but `sed -i … company/harness/x` does not. */
function writeTarget(cmd: string): string {
  const m = WRITE_OP.exec(cmd);
  return m ? cmd.slice(m.index) : '';
}

export function denyReason(tool: string, input: Record<string, unknown>, cwd: string): string | null {
  if (WRITE_TOOLS.has(tool) || tool === 'Read') {
    const p = pathOf(input);
    if (!p) return null;
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    if (SECRET_FILE.test(abs)) return 'That file holds secrets and is off limits.';
    if (tool === 'Read') return null;
    if (abs.startsWith('/tmp/')) return null;
    const rel = relative(cwd, abs);
    if (rel.startsWith('..') || isAbsolute(rel)) return 'Writing outside the Quad checkout is not allowed.';
    if (locked(rel)) return `${rel} is locked: only the owner changes the engine, workflows and dashboard.`;
    return null;
  }
  if (tool === 'Bash') {
    const cmd = String(input.command ?? '');
    for (const [re, why] of BASH_DENY) if (re.test(cmd)) return why;
    if (LOCKED_IN_CMD.test(writeTarget(cmd))) return 'That command changes a locked path.';
    return null;
  }
  return null;
}

export function guardHooks(cwd: string, onDeny?: (tool: string, reason: string) => void): Options['hooks'] {
  return {
    PreToolUse: [{
      hooks: [async (input) => {
        if (input.hook_event_name !== 'PreToolUse') return {};
        const reason = denyReason(input.tool_name, (input.tool_input ?? {}) as Record<string, unknown>, cwd);
        if (!reason) return {};
        onDeny?.(input.tool_name, reason);
        return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } };
      }],
    }],
  };
}
```

The guards are a first line of defence. The real enforcement is that the GitHub App has no `workflows` permission and that `release` refuses locked paths (Task 11). A determined employee could still find ways round a regex. SPIKE.md records whether environment scrubbing also protects the auth token.

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run test/guards.test.ts && npx tsc --noEmit`
Expected: PASS (5 tests). If one command case fails, adjust only the regex for that case, then rerun the whole file.

- [ ] **Step 5: Commit**

```bash
git add company/harness/src/guards.ts company/harness/test/guards.test.ts
git commit -m "Company engine: safety guards

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: Live events and heartbeat

**Files:**
- Create: `company/harness/src/events.ts`
- Test: `company/harness/test/events.test.ts`

**Interfaces:**
- Consumes: `Sql`; the `SDKMessage` type.
- Produces:
  - `EventIn = { kind: 'tool' | 'say' | 'status' | 'end' | 'deny'; tool?: string; target?: string; text?: string }`
  - `eventsFrom(m: SDKMessage): EventIn[]`
  - `describeTarget(input: unknown): string`
  - `class EventSink`, with `constructor(sql, shiftId: number, employee: string, flushMs = 2000)`, `push(...e: EventIn[])`, `flush(): Promise<void>` and `close(): Promise<void>`. Every flush that writes events also sets `shifts.heartbeat_at`, and the heartbeat is refreshed at least once a minute even when nothing happens.

- [ ] **Step 1: Write the failing tests**

`company/harness/test/events.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { freshNotebook } from './helpers.js';
import { eventsFrom, EventSink } from '../src/events.js';

const assistant = (content: unknown[]) => ({ type: 'assistant', message: { content }, parent_tool_use_id: null, uuid: 'u', session_id: 's' }) as never;

describe('events', () => {
  it('turns tool calls and text into short events', () => {
    const ev = eventsFrom(assistant([
      { type: 'text', text: '  Looking at the planner page. ' },
      { type: 'tool_use', id: '1', name: 'Read', input: { file_path: 'src/app/PlannerPage.tsx' } },
      { type: 'tool_use', id: '2', name: 'Bash', input: { command: 'npm   run\nbuild' } },
      { type: 'tool_use', id: '3', name: 'mcp__office__post', input: { work_item: 4, text: 'hi' } },
    ]));
    expect(ev).toEqual([
      { kind: 'say', text: 'Looking at the planner page.' },
      { kind: 'tool', tool: 'Read', target: 'src/app/PlannerPage.tsx' },
      { kind: 'tool', tool: 'Bash', target: 'npm run build' },
      { kind: 'tool', tool: 'office.post', target: '4' },
    ]);
    expect(eventsFrom({ type: 'result', subtype: 'success' } as never)).toEqual([{ kind: 'end', text: 'success' }]);
  });

  it('writes batches in order and beats the heartbeat', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, heartbeat_at) values (1,'hello','sonnet','subscription', now() - interval '1 hour')");
    const sink = new EventSink(sql, 1, 'hello', 60_000);
    sink.push({ kind: 'tool', tool: 'Read', target: 'a' }, { kind: 'say', text: 'b' });
    await sink.close();
    const rows = await sql.q<{ kind: string; target: string | null }>('select kind, target from events order by id');
    expect(rows).toEqual([{ kind: 'tool', target: 'a' }, { kind: 'say', target: null }]);
    const [s] = await sql.q<{ fresh: boolean }>("select heartbeat_at > now() - interval '1 minute' as fresh from shifts");
    expect(s.fresh).toBe(true);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/events.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `events.ts`**

`company/harness/src/events.ts`:

```ts
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';

export interface EventIn { kind: 'tool' | 'say' | 'status' | 'end' | 'deny'; tool?: string; target?: string; text?: string }

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const shortTool = (n: string) => n.replace(/^mcp__office__/, 'office.');

export function describeTarget(input: unknown): string {
  if (!input || typeof input !== 'object') return '';
  const i = input as Record<string, unknown>;
  const v = i.file_path ?? i.notebook_path ?? i.command ?? i.pattern ?? i.url ?? i.query ?? i.work_item ?? i.title ?? i.text ?? i.description;
  return v == null ? '' : clip(String(v).replace(/\s+/g, ' ').trim(), 160);
}

export function eventsFrom(m: SDKMessage): EventIn[] {
  if (m.type === 'assistant') {
    const out: EventIn[] = [];
    for (const b of m.message.content as Array<{ type: string; text?: string; name?: string; input?: unknown }>) {
      if (b.type === 'tool_use') out.push({ kind: 'tool', tool: shortTool(b.name!), target: describeTarget(b.input) });
      else if (b.type === 'text' && b.text?.trim()) out.push({ kind: 'say', text: clip(b.text.trim(), 300) });
    }
    return out;
  }
  if (m.type === 'result') return [{ kind: 'end', text: m.subtype }];
  return [];
}

export class EventSink {
  private buf: EventIn[] = [];
  private lastBeat = 0;
  private timer: NodeJS.Timeout;
  constructor(private sql: Sql, private shift: number, private employee: string, flushMs = 2000) {
    this.timer = setInterval(() => void this.flush().catch(() => {}), flushMs);
  }
  push(...e: EventIn[]) { this.buf.push(...e); }
  async flush() {
    const batch = this.buf.splice(0);
    if (batch.length) {
      await this.sql.q(
        `insert into events (shift, employee, kind, tool, target, text)
         select $1, $2, e->>'kind', e->>'tool', e->>'target', e->>'text'
           from jsonb_array_elements($3::jsonb) with ordinality as t(e, n) order by n`,
        [this.shift, this.employee, JSON.stringify(batch)]);
    }
    if (batch.length || Date.now() - this.lastBeat > 60_000) {
      await this.sql.q('update shifts set heartbeat_at = now() where id = $1', [this.shift]);
      this.lastBeat = Date.now();
    }
  }
  async close() { clearInterval(this.timer); await this.flush(); }
}
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run test/events.test.ts && npx tsc --noEmit`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add company/harness/src/events.ts company/harness/test/events.test.ts
git commit -m "Company engine: live events and heartbeat

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: GitHub port and test fakes

> Built. Task 9b replaces this task's `github.ts`, `github.test.ts` and `fakeGitHub`. Later tasks use the Task 9b interfaces.

**Files:**
- Create: `company/harness/src/github.ts`
- Modify: `company/harness/test/helpers.ts` (add the fakes and role fixtures)
- Test: `company/harness/test/github.test.ts`

**Interfaces:**
- Consumes: `ChangedFile`, `Role`.
- Produces:
  - `GitHubPort`, with the methods listed in the code below
  - `realGitHub(o: { appId: string; privateKey: string; repo: string; cwd: string; fetchFn?: typeof fetch; pollMs?: number }): GitHubPort`
  - `noGitHub(cwd: string): GitHubPort` (local runs: the git reads work, and anything that needs GitHub throws, except `dispatch`, which only logs)
  - Test helpers: `fakeGitHub(overrides?)`, which returns a port plus a `calls: string[]` log; `role(id, extra?)`; `ALL_ROLES: Map<string, Role>`

- [ ] **Step 1: Write the failing test**

`company/harness/test/github.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { realGitHub } from '../src/github.js';

describe('realGitHub', () => {
  it('gets an installation token, then reads a PR, its files and CI', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    const seen: string[] = [];
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
    const fetchFn = (async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.github.com', '');
      seen.push(`${init?.method ?? 'GET'} ${path} ${String((init?.headers as Record<string, string>).authorization).slice(0, 12)}`);
      if (path === '/repos/o/r/installation') return json({ id: 9 });
      if (path === '/app/installations/9/access_tokens') return json({ token: 'ghs_x', expires_at: new Date(Date.now() + 3600e3).toISOString() }, 201);
      if (path === '/repos/o/r/pulls/7') return json({ state: 'open', merged: false, head: { sha: 'abc' } });
      if (path.startsWith('/repos/o/r/pulls/7/files')) return json(path.includes('page=1') ? [{ filename: 'src/a.tsx', additions: 3, deletions: 1 }] : []);
      if (path.startsWith('/repos/o/r/commits/abc/check-runs')) return json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
      return json({ message: 'nope' }, 404);
    }) as typeof fetch;
    const gh = realGitHub({ appId: '1', privateKey: pem, repo: 'o/r', cwd: '/tmp', fetchFn });
    expect(await gh.prInfo(7)).toEqual({ headSha: 'abc', state: 'open', files: [{ path: 'src/a.tsx', additions: 3, deletions: 1 }] });
    expect(await gh.ciGreen('abc')).toBe(true);
    expect(seen[0]).toMatch(/^GET \/repos\/o\/r\/installation Bearer eyJ/);
    expect(seen.filter(s => s.includes('access_tokens'))).toHaveLength(1);
    expect(seen.at(-1)).toMatch(/Bearer ghs_x/);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run test/github.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `github.ts`**

`company/harness/src/github.ts`:

```ts
import { createSign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ChangedFile } from './types.js';

const exec = promisify(execFile);

export interface GitHubPort {
  currentBranch(): Promise<string>;
  /** Committed changes on HEAD compared with origin/main, plus whether uncommitted edits exist. */
  localChanges(): Promise<{ files: ChangedFile[]; diff: string; dirty: boolean }>;
  /** create=true: new branch from origin/main. create=false: check out the existing remote branch. */
  checkout(branch: string, create: boolean): Promise<void>;
  pushBranch(branch: string): Promise<void>;
  openOrUpdatePr(branch: string, title: string, body: string): Promise<number>;
  prInfo(pr: number): Promise<{ headSha: string; state: 'open' | 'closed' | 'merged'; files: ChangedFile[] }>;
  ciGreen(sha: string): Promise<boolean>;
  merge(pr: number, headSha: string): Promise<string>;
  revert(sha: string): Promise<void>;
  productionStatus(sha: string, timeoutMs: number): Promise<'success' | 'failure' | 'timeout'>;
  dispatch(workflow: string, inputs: Record<string, string>): Promise<void>;
}

function gitIn(cwd: string) {
  return async (...args: string[]) => {
    try {
      return (await exec('git', args, { cwd, maxBuffer: 64 * 1024 * 1024 })).stdout.trim();
    } catch (e) {
      throw new Error(String((e as Error).message).replace(/x-access-token:[^@\s]+@/g, 'x-access-token:***@'));
    }
  };
}

function parseNumstat(out: string): ChangedFile[] {
  return out.split('\n').filter(Boolean).map(l => {
    const [a, d, ...p] = l.split('\t');
    return { path: p.join('\t'), additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d) };
  });
}

export function realGitHub(o: { appId: string; privateKey: string; repo: string; cwd: string; fetchFn?: typeof fetch; pollMs?: number }): GitHubPort {
  const f = o.fetchFn ?? fetch;
  const git = gitIn(o.cwd);
  const owner = o.repo.split('/')[0];
  let token: { value: string; expires: number } | null = null;

  const jwt = () => {
    const now = Math.floor(Date.now() / 1000);
    const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: now - 60, exp: now + 540, iss: o.appId })}`;
    return `${body}.${createSign('RSA-SHA256').update(body).sign(o.privateKey, 'base64url')}`;
  };

  async function api<T>(path: string, init: RequestInit = {}, bearer?: string): Promise<T> {
    const res = await f(`https://api.github.com${path}`, {
      ...init,
      headers: {
        accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        authorization: `Bearer ${bearer ?? (await tok())}`,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    if (!res.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`);
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  async function tok(): Promise<string> {
    if (token && token.expires - Date.now() > 5 * 60_000) return token.value;
    const j = jwt();
    const inst = await api<{ id: number }>(`/repos/${o.repo}/installation`, {}, j);
    const t = await api<{ token: string; expires_at: string }>(`/app/installations/${inst.id}/access_tokens`, { method: 'POST' }, j);
    token = { value: t.token, expires: Date.parse(t.expires_at) };
    return t.token;
  }

  const remote = async () => `https://x-access-token:${await tok()}@github.com/${o.repo}.git`;
  const fetchMain = async () => { await git('fetch', '--quiet', await remote(), '+refs/heads/main:refs/remotes/origin/main'); };
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const R = `/repos/${o.repo}`;

  return {
    currentBranch: () => git('rev-parse', '--abbrev-ref', 'HEAD'),
    async localChanges() {
      await fetchMain();
      return {
        files: parseNumstat(await git('diff', '--numstat', 'origin/main...HEAD')),
        diff: await git('diff', 'origin/main...HEAD'),
        dirty: (await git('status', '--porcelain')).length > 0,
      };
    },
    async checkout(branch, create) {
      await fetchMain();
      if (create) { await git('checkout', '--quiet', '-B', branch, 'origin/main'); return; }
      await git('fetch', '--quiet', await remote(), `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
      await git('checkout', '--quiet', '-B', branch, `origin/${branch}`);
    },
    async pushBranch(branch) {
      if (branch === 'main') throw new Error('refusing to push main');
      await git('push', '--quiet', '--force', await remote(), `HEAD:refs/heads/${branch}`);
    },
    async openOrUpdatePr(branch, title, body) {
      const open = await api<Array<{ number: number }>>(`${R}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
      if (open[0]) {
        await api(`${R}/pulls/${open[0].number}`, { method: 'PATCH', body: JSON.stringify({ title, body }) });
        return open[0].number;
      }
      const pr = await api<{ number: number }>(`${R}/pulls`, { method: 'POST', body: JSON.stringify({ title, body, head: branch, base: 'main' }) });
      return pr.number;
    },
    async prInfo(pr) {
      const p = await api<{ state: string; merged: boolean; head: { sha: string } }>(`${R}/pulls/${pr}`);
      const files: ChangedFile[] = [];
      for (let page = 1; page <= 30; page++) {
        const batch = await api<Array<{ filename: string; additions: number; deletions: number }>>(`${R}/pulls/${pr}/files?per_page=100&page=${page}`);
        files.push(...batch.map(b => ({ path: b.filename, additions: b.additions, deletions: b.deletions })));
        if (batch.length < 100) break;
      }
      return { headSha: p.head.sha, state: p.merged ? 'merged' : (p.state as 'open' | 'closed'), files };
    },
    async ciGreen(sha) {
      const r = await api<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(`${R}/commits/${sha}/check-runs?check_name=ci`);
      return r.check_runs.length > 0 && r.check_runs.every(c => c.status === 'completed' && c.conclusion === 'success');
    },
    async merge(pr, headSha) {
      const r = await api<{ sha: string }>(`${R}/pulls/${pr}/merge`, { method: 'PUT', body: JSON.stringify({ merge_method: 'squash', sha: headSha }) });
      return r.sha;
    },
    async revert(sha) {
      await fetchMain();
      await git('checkout', '--quiet', '-B', 'company-revert', 'origin/main');
      await git('-c', 'user.name=Quad Company', '-c', 'user.email=quad-company@users.noreply.github.com', 'revert', '--no-edit', sha);
      await git('push', '--quiet', await remote(), 'HEAD:refs/heads/main');
    },
    async productionStatus(sha, timeoutMs) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const deps = await api<Array<{ id: number }>>(`${R}/deployments?sha=${sha}&environment=Production`);
        if (deps[0]) {
          const [st] = await api<Array<{ state: string }>>(`${R}/deployments/${deps[0].id}/statuses?per_page=1`);
          if (st?.state === 'success') return 'success';
          if (st && ['failure', 'error'].includes(st.state)) return 'failure';
        }
        await sleep(o.pollMs ?? 15_000);
      }
      return 'timeout';
    },
    async dispatch(workflow, inputs) {
      await api(`${R}/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) });
    },
  };
}

export function noGitHub(cwd: string): GitHubPort {
  const git = gitIn(cwd);
  const off = async (): Promise<never> => { throw new Error('GitHub is not configured in local mode'); };
  return {
    currentBranch: () => git('rev-parse', '--abbrev-ref', 'HEAD'),
    async localChanges() {
      return { files: parseNumstat(await git('diff', '--numstat', 'main...HEAD')), diff: await git('diff', 'main...HEAD'), dirty: (await git('status', '--porcelain')).length > 0 };
    },
    async checkout(branch, create) { await git('checkout', '--quiet', ...(create ? ['-B', branch, 'main'] : [branch])); },
    pushBranch: off, openOrUpdatePr: off, prInfo: off, ciGreen: off, merge: off, revert: off, productionStatus: off,
    async dispatch(workflow, inputs) { console.log(`[local] would start ${workflow}`, inputs); },
  };
}
```

- [ ] **Step 4: Add the fakes to `test/helpers.ts`**

Replace `company/harness/test/helpers.ts` with:

```ts
import { pgliteSql, type Sql } from '../src/db.js';
import type { GitHubPort } from '../src/github.js';
import type { Role } from '../src/roles.js';

export async function freshNotebook(): Promise<Sql> { return pgliteSql(); }

export function fakeGitHub(o: Partial<GitHubPort> = {}): GitHubPort & { calls: string[] } {
  const calls: string[] = [];
  const base: GitHubPort = {
    currentBranch: async () => 'w/1-test',
    localChanges: async () => ({ files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }], diff: '+const ok = 1;', dirty: false }),
    checkout: async (b, c) => { calls.push(`checkout ${b}${c ? ' new' : ''}`); },
    pushBranch: async (b) => { calls.push(`push ${b}`); },
    openOrUpdatePr: async () => { calls.push('pr'); return 7; },
    prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] }),
    ciGreen: async () => true,
    merge: async (pr) => { calls.push(`merge ${pr}`); return 'merged1'; },
    revert: async (s) => { calls.push(`revert ${s}`); },
    productionStatus: async () => 'success',
    dispatch: async (w) => { calls.push(`dispatch ${w}`); },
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
  role('accessibility-reviewer', { owns_checks: ['accessibility'] }), role('architect', { model: 'fable' }),
  role('engineer', { headcount: 2 }), role('code-reviewer', { owns_checks: ['code-review'] }),
  role('security-reviewer', { model: 'fable', owns_checks: ['security'] }), role('devils-advocate'),
  role('qa-tester', { owns_checks: ['tests'], model: 'sonnet' }), role('user-tester'), role('counsel', { owns_checks: ['legal'] }),
  role('claims-checker', { owns_checks: ['claims'] }), role('release-manager'), role('site-watcher', { model: 'sonnet' }),
  role('hr-lead', { billing: 'credits' }), role('hello', { model: 'sonnet' }),
].map(r => [r.id, r]));
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npx vitest run && npx tsc --noEmit`
Expected: every test so far passes.

- [ ] **Step 6: Commit**

```bash
git add company/harness/src/github.ts company/harness/test/github.test.ts company/harness/test/helpers.ts
git commit -m "Company engine: GitHub port and test fakes

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9b: GitHub port fix round (security amendment)

Task 9 is built. Reviews found holes that let an employee reach the harness's secrets or slip a locked file past the release gate. This task fixes the port. Tasks 11, 13 and 15 below already use what it produces.

What it fixes:
- The harness ran git as itself inside the employee's working tree. A planted `.git/hooks/*`, `core.fsmonitor`, `core.hooksPath`, `filter.*` or `diff.external` then ran with every secret. Now the harness runs git in the employee's clone (`workDir`) only as the worker user. It reads the employee's work by fetching it into its own clone (`harnessGitDir`), and it diffs, pushes, reverts and checks out release heads only there. Every harness git call passes `-c core.hooksPath=/dev/null -c core.fsmonitor=false` with `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1` and `GIT_CONFIG_GLOBAL=/dev/null`.
- The installation token was in git's argv, where any process can read it with `ps`. Now it reaches git only through `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0` as an `http.https://github.com/.extraheader`. Errors are redacted anyway.
- `git diff --numstat` reported renames as `company/{harness/src => other}/x.ts`, which no locked glob matches, and `prInfo` dropped `previous_filename`. Now both sides of a rename are listed: the local diff uses `--no-renames -z`, and `prInfo` adds `previous_filename`. A PR whose file list GitHub truncates is refused.
- Minors: concurrent token mints share one request; a 401 clears the token and retries once; fetch and git have timeouts; a failed revert runs `revert --abort`; `productionStatus` keeps polling through a passing API error; `noGitHub.checkout` ends with `--`; the fakes record their arguments and refuse `pushBranch('main')` like the real port.

**Files:**
- Create: `company/harness/src/isolate.ts`
- Replace: `company/harness/src/github.ts`, `company/harness/test/github.test.ts`
- Modify: `company/harness/test/helpers.ts` (only `fakeGitHub` changes)

**Interfaces:**
- Consumes: `ChangedFile`; `SpawnOptions` and `SpawnedProcess` from the SDK.
- Produces, from `isolate.ts`:
  - `SAFE_PATH: string`: the node binary's folder plus the system folders
  - `CLAUDE_ENV: RegExp`: the variable names the employee's claude may receive (`CLAUDE_CODE_*`, `CLAUDE_AGENT_SDK_*`, `ANTHROPIC_API_KEY`, `DISABLE_AUTOUPDATER`, `BUN_ENABLE_CRASH_REPORTING`)
  - `sudoArgv(user: string, command: string, args: string[], keep?: string[], fixed?: Record<string, string>): string[]`: arguments for `/usr/bin/sudo`. Values of `keep` travel through `--preserve-env`, never on argv.
  - `SpawnFn`, and `claudeSpawn(user: string, spawnFn?: SpawnFn): (o: SpawnOptions) => SpawnedProcess`, the SDK's `spawnClaudeCodeProcess`
- Produces, from `github.ts`:
  - `GitHubPort`: the Task 9 methods, plus `checkoutPr(pr: number, headSha: string): Promise<string>`, which checks out the PR head in the harness clone and returns that folder. `pushBranch` now pushes the exact commit that the last `localChanges()` inspected.
  - `GitHubOptions = { appId; privateKey; repo; harnessGitDir: string; workDir: string; isolateAs?: string; remoteUrl?: string; fetchFn?; pollMs?; now?: () => number; httpTimeoutMs?; gitTimeoutMs? }`
  - `realGitHub(o: GitHubOptions): GitHubPort`. It replaces Task 9's `cwd` option.
  - `noGitHub(workDir: string): GitHubPort`. Local runs; it diffs against `origin/main`.
  - `redact(text: string, secrets?: string[]): string`
  - Fakes: `fakeGitHub` now logs `pr <branch>`, `merge <pr>@<sha>` and `checkoutPr <pr>@<sha>`. Its `checkoutPr` returns `/tmp`, and `pushBranch('main')` throws.

- [ ] **Step 1: Write the failing tests**

Replace `company/harness/test/github.test.ts` with the following. The git tests build throwaway repos in the temp folder, and the "never runs hooks" test plants a hook, an fsmonitor and a `diff.external` in the employee clone. `isolateAs` is left unset, so no test needs sudo.

```ts
import { describe, it, expect } from 'vitest';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { realGitHub, redact } from '../src/github.js';
import { sudoArgv } from '../src/isolate.js';
import { fakeGitHub } from './helpers.js';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
const LONG_TOKEN = `ghs_${'A1b2C3d4'.repeat(5)}`;

/** A fake GitHub API. `clock` drives token expiry; pulls/9 fails and echoes the token back. */
function fakeApi(o: { clock?: () => number; token?: string } = {}) {
  const seen: string[] = [];
  const auth: Record<string, string> = {};
  let unauthorizedOnce = true;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status });
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const path = url.replace('https://api.github.com', '');
    const a = String((init?.headers as Record<string, string>).authorization);
    seen.push(`${init?.method ?? 'GET'} ${path} ${a.slice(0, 12)}`);
    auth[path] = a;
    await new Promise(r => setTimeout(r, 2));
    if (path === '/repos/o/r/installation') return json({ id: 9 });
    if (path === '/app/installations/9/access_tokens')
      return json({ token: o.token ?? 'ghs_x', expires_at: new Date((o.clock ?? Date.now)() + 3600e3).toISOString() }, 201);
    if (path === '/repos/o/r/pulls/7') return json({ state: 'open', merged: false, head: { sha: 'abc' }, changed_files: 1 });
    if (path.startsWith('/repos/o/r/pulls/7/files')) return json(path.includes('page=1') ? [{ filename: 'src/a.tsx', additions: 3, deletions: 1 }] : []);
    if (path === '/repos/o/r/pulls/8') return json({ state: 'open', merged: false, head: { sha: 'def' }, changed_files: 1 });
    if (path.startsWith('/repos/o/r/pulls/8/files'))
      return json([{ filename: 'company/other/x.ts', previous_filename: 'company/harness/src/x.ts', status: 'renamed', additions: 0, deletions: 0 }]);
    if (path === '/repos/o/r/pulls/9') return json({ message: `boom ${o.token ?? 'ghs_x'} -----BEGIN RSA PRIVATE KEY-----abc` }, 500);
    if (path.startsWith('/repos/o/r/commits/abc/check-runs')) return json({ check_runs: [{ status: 'completed', conclusion: 'success' }] });
    if (path.startsWith('/repos/o/r/commits/old/check-runs')) {
      if (unauthorizedOnce) { unauthorizedOnce = false; return json({ message: 'Bad credentials' }, 401); }
      return json({ check_runs: [] });
    }
    return json({ message: 'nope' }, 404);
  }) as typeof fetch;
  return { fetchFn, seen, auth, mints: () => seen.filter(s => s.includes('access_tokens')).length };
}

const opts = { appId: '1', privateKey: pem, repo: 'o/r', harnessGitDir: '/nonexistent/harness', workDir: '/nonexistent/work' };

/** git for building test repos, with no user or system config. */
const g = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...a],
  { cwd, env: { PATH: process.env.PATH ?? '', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).toString();

/** origin (bare) with company/harness/src/x.ts on main, plus a harness clone and an employee clone. */
async function repos() {
  const root = await mkdtemp(join(tmpdir(), 'gh-'));
  const origin = join(root, 'origin.git'), seed = join(root, 'seed'), harness = join(root, 'harness'), work = join(root, 'work');
  g(root, 'init', '--quiet', '--bare', origin);
  g(root, 'init', '--quiet', seed);
  await mkdir(join(seed, 'company/harness/src'), { recursive: true });
  await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 1;\n');
  g(seed, 'add', '-A');
  g(seed, 'commit', '--quiet', '-m', 'seed');
  g(seed, 'push', '--quiet', origin, 'HEAD:refs/heads/main');
  g(root, 'clone', '--quiet', origin, harness);
  g(root, 'clone', '--quiet', origin, work);
  return { root, origin, harness, work };
}

describe('realGitHub API', () => {
  it('gets an installation token, then reads a PR, its files and CI', async () => {
    const api = fakeApi();
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn });
    expect(await gh.prInfo(7)).toEqual({ headSha: 'abc', state: 'open', files: [{ path: 'src/a.tsx', additions: 3, deletions: 1 }] });
    expect(await gh.ciGreen('abc')).toBe(true);
    expect(api.seen[0]).toMatch(/^GET \/repos\/o\/r\/installation Bearer eyJ/);
    expect(api.mints()).toBe(1);
    expect(api.seen.at(-1)).toMatch(/Bearer ghs_x/);
  });

  it('signs a short-lived app JWT that verifies with the public key', async () => {
    const api = fakeApi();
    await realGitHub({ ...opts, fetchFn: api.fetchFn }).ciGreen('abc');
    const jwt = api.auth['/repos/o/r/installation'].replace(/^Bearer /, '');
    const [h, p, sig] = jwt.split('.');
    const claims = JSON.parse(Buffer.from(p, 'base64url').toString()) as { iat: number; exp: number; iss: string };
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' });
    expect(claims.iss).toBe('1');
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
    expect(createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, sig, 'base64url')).toBe(true);
  });

  it('mints a new token only when the old one is about to expire', async () => {
    let clock = Date.parse('2027-01-01T00:00:00Z');
    const api = fakeApi({ clock: () => clock });
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn, now: () => clock });
    await gh.ciGreen('abc');
    clock += 50 * 60_000;
    await gh.ciGreen('abc');
    expect(api.mints()).toBe(1);
    clock += 6 * 60_000;
    await gh.ciGreen('abc');
    expect(api.mints()).toBe(2);
  });

  it('mints once for concurrent callers', async () => {
    const api = fakeApi();
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn });
    await Promise.all([gh.ciGreen('abc'), gh.ciGreen('abc'), gh.prInfo(7), gh.ciGreen('abc')]);
    expect(api.mints()).toBe(1);
  });

  it('on a 401, drops the token, mints a new one and retries once', async () => {
    const api = fakeApi();
    const gh = realGitHub({ ...opts, fetchFn: api.fetchFn });
    await gh.ciGreen('abc');
    expect(await gh.ciGreen('old')).toBe(false);
    expect(api.mints()).toBe(2);
  });

  it('lists both sides of a rename', async () => {
    const gh = realGitHub({ ...opts, fetchFn: fakeApi().fetchFn });
    expect((await gh.prInfo(8)).files.map(f => f.path)).toEqual(['company/other/x.ts', 'company/harness/src/x.ts']);
  });

  it('keeps tokens and keys out of API errors', async () => {
    const gh = realGitHub({ ...opts, fetchFn: fakeApi({ token: LONG_TOKEN }).fetchFn });
    const err = String(await gh.prInfo(9).catch((e: Error) => e));
    expect(err).toMatch(/500/);
    for (const bad of [LONG_TOKEN, 'ghs_', 'BEGIN RSA']) expect(err).not.toContain(bad);
  });
});

describe('realGitHub git', () => {
  it('sees a file moved out of a locked folder as both paths, and pushes exactly what it inspected', async () => {
    const r = await repos();
    await mkdir(join(r.work, 'company/other'), { recursive: true });
    g(r.work, 'checkout', '--quiet', '-b', 'w/1-move');
    g(r.work, 'mv', 'company/harness/src/x.ts', 'company/other/x.ts');
    g(r.work, 'commit', '--quiet', '-m', 'move');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    expect(await gh.currentBranch()).toBe('w/1-move');
    const local = await gh.localChanges();
    expect(local.files.map(f => f.path).sort()).toEqual(['company/harness/src/x.ts', 'company/other/x.ts']);
    expect(local.dirty).toBe(false);
    expect(local.diff).toMatch(/\+\+\+ b\/company\/other\/x\.ts/);
    await gh.pushBranch('w/1-move');
    expect(g(r.origin, 'rev-parse', 'refs/heads/w/1-move').trim()).toBe(g(r.work, 'rev-parse', 'HEAD').trim());
    await expect(gh.pushBranch('main')).rejects.toThrow(/main/);
  });

  it('never runs hooks or fsmonitor planted in the employee clone', async () => {
    const r = await repos();
    const marker = join(r.root, 'pwned');
    const evil = join(r.root, 'evil.sh');
    await writeFile(evil, `#!/bin/sh\ntouch ${marker}\n`);
    await chmod(evil, 0o755);
    for (const h of ['post-checkout', 'pre-push', 'reference-transaction', 'post-index-change'])
      await writeFile(join(r.work, '.git/hooks', h), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    g(r.work, 'config', 'core.fsmonitor', evil);
    g(r.work, 'config', 'diff.external', evil);
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await gh.checkout('w/2-new', true);
    await writeFile(join(r.work, 'y.ts'), 'export const y = 2;\n');
    const safe = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
    g(r.work, ...safe, 'add', 'y.ts');
    g(r.work, ...safe, 'commit', '--quiet', '-m', 'y');
    expect((await gh.localChanges()).files.map(f => f.path)).toEqual(['y.ts']);
    await gh.pushBranch('w/2-new');
    expect(existsSync(marker)).toBe(false);
  });

  it('keeps the token out of git errors', async () => {
    const r = await repos();
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: '/nonexistent/repo.git', fetchFn: fakeApi({ token: LONG_TOKEN }).fetchFn });
    const err = String(await gh.localChanges().catch((e: Error) => e));
    expect(err).toMatch(/git failed/);
    const basic = Buffer.from(`x-access-token:${LONG_TOKEN}`).toString('base64');
    for (const bad of [LONG_TOKEN, 'ghs_', basic, 'BEGIN RSA']) expect(err).not.toContain(bad);
  });

  it('aborts a revert that conflicts, leaving the harness clone clean', async () => {
    const r = await repos();
    const seed = join(r.root, 'seed');
    await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 2;\n');
    g(seed, 'commit', '--quiet', '-am', 'two');
    const two = g(seed, 'rev-parse', 'HEAD').trim();
    await writeFile(join(seed, 'company/harness/src/x.ts'), 'export const x = 3;\n');
    g(seed, 'commit', '--quiet', '-am', 'three');
    g(seed, 'push', '--quiet', r.origin, 'HEAD:refs/heads/main');
    const gh = realGitHub({ ...opts, harnessGitDir: r.harness, workDir: r.work, remoteUrl: r.origin, fetchFn: fakeApi().fetchFn });
    await expect(gh.revert(two)).rejects.toThrow(/git failed/);
    expect(g(r.harness, 'status', '--porcelain').trim()).toBe('');
    expect(existsSync(join(r.harness, '.git/REVERT_HEAD'))).toBe(false);
  });
});

describe('isolation helpers', () => {
  it('sudo argv starts a clean environment and rejects odd user names', () => {
    expect(sudoArgv('worker', 'git', ['status']).slice(0, 7)).toEqual(['-n', '-u', 'worker', '-H', '--', '/usr/bin/env', '-i']);
    expect(sudoArgv('worker', 'git', ['status']).slice(-2)).toEqual(['git', 'status']);
    expect(() => sudoArgv('root; rm', 'git', [])).toThrow(/user/);
    expect(() => sudoArgv('worker', 'git', [], ['NOTEBOOK_URL'])).toThrow(/NOTEBOOK_URL/);
  });

  it('redacts tokens, JWTs and keys', () => {
    expect(redact(`a ${LONG_TOKEN} b`)).not.toContain('ghs_');
    expect(redact('x eyJabc.eyJdef.sig y')).toBe('x ***jwt*** y');
    expect(redact('AUTHORIZATION: basic eDp5')).toBe('AUTHORIZATION: basic ***');
  });
});

describe('fakeGitHub', () => {
  it('records arguments and refuses to push main, like the real port', async () => {
    const gh = fakeGitHub();
    await gh.pushBranch('w/1-test');
    await gh.openOrUpdatePr('w/1-test', 't', 'b');
    await gh.merge(7, 'sha1');
    expect(gh.calls).toEqual(['push w/1-test', 'pr w/1-test', 'merge 7@sha1']);
    await expect(gh.pushBranch('main')).rejects.toThrow(/main/);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/github.test.ts`
Expected: FAIL, because `../src/isolate.js`, `redact` and the new options are missing.

- [ ] **Step 3: Write `isolate.ts`**

`company/harness/src/isolate.ts`:

```ts
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';

/** PATH for anything the harness starts as the worker: node (for npm and tests) plus the system dirs. */
export const SAFE_PATH = [dirname(process.execPath), '/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'].join(':');

/** The only variables the employee's claude may receive: Claude auth and Claude's own settings. */
export const CLAUDE_ENV = /^(CLAUDE_CODE_[A-Z0-9_]+|CLAUDE_AGENT_SDK_[A-Z0-9_]+|ANTHROPIC_API_KEY|DISABLE_AUTOUPDATER|BUN_ENABLE_CRASH_REPORTING)$/;

const USER = /^[a-z_][a-z0-9_-]{0,31}$/;

/**
 * sudo arguments that run `command args` as `user` in a fresh environment.
 * Secret values never go on argv (anyone can read argv with ps): the variables named in `keep` travel
 * from sudo's own environment through --preserve-env. `fixed` holds non-secret values only.
 */
export function sudoArgv(user: string, command: string, args: string[], keep: string[] = [], fixed: Record<string, string> = {}): string[] {
  if (!USER.test(user)) throw new Error(`Bad user name: ${user.slice(0, 40)}`);
  for (const k of keep) if (!CLAUDE_ENV.test(k)) throw new Error(`${k} may not be passed to the worker`);
  const vars = { HOME: `/home/${user}`, PATH: SAFE_PATH, TMPDIR: '/tmp', LANG: 'C.UTF-8', ...fixed };
  return ['-n', '-u', user, '-H', ...(keep.length ? [`--preserve-env=${keep.join(',')}`] : []), '--',
    '/usr/bin/env', ...(keep.length ? [] : ['-i']), ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), command, ...args];
}

export type SpawnFn = (command: string, args: string[], options: {
  cwd?: string; env: Record<string, string>; stdio: ['pipe', 'pipe', 'inherit']; signal?: AbortSignal;
}) => SpawnedProcess;

const nodeSpawn: SpawnFn = (command, args, options) => spawn(command, args, options);

/** The SDK's spawnClaudeCodeProcess: start the employee's claude as `user`, with only Claude's variables. */
export function claudeSpawn(user: string, spawnFn: SpawnFn = nodeSpawn): (o: SpawnOptions) => SpawnedProcess {
  return (o) => {
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.env)) if (v != null && CLAUDE_ENV.test(k)) env[k] = v;
    return spawnFn('/usr/bin/sudo', sudoArgv(user, o.command, o.args, Object.keys(env), { CI: '1' }),
      { cwd: o.cwd, env, stdio: ['pipe', 'pipe', 'inherit'], signal: o.signal });
  };
}
```

- [ ] **Step 4: Replace `github.ts`**

`company/harness/src/github.ts`:

```ts
import { createSign } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ChangedFile } from './types.js';
import { SAFE_PATH, sudoArgv } from './isolate.js';

const exec = promisify(execFile);

export interface GitHubPort {
  /** The branch checked out in the employee's clone. */
  currentBranch(): Promise<string>;
  /** The employee's committed work compared with origin/main, plus whether uncommitted edits exist. Records the inspected commit for pushBranch. */
  localChanges(): Promise<{ files: ChangedFile[]; diff: string; dirty: boolean }>;
  /** Shift start, before the employee runs. create=true: new branch from origin/main. create=false: the existing remote branch. */
  checkout(branch: string, create: boolean): Promise<void>;
  /** Pushes the commit the last localChanges() inspected. Never main. */
  pushBranch(branch: string): Promise<void>;
  openOrUpdatePr(branch: string, title: string, body: string): Promise<number>;
  /** files lists both sides of a rename. */
  prInfo(pr: number): Promise<{ headSha: string; state: 'open' | 'closed' | 'merged'; files: ChangedFile[] }>;
  /** Checks out the PR head, which must be headSha, in a harness-owned clone and returns that directory. */
  checkoutPr(pr: number, headSha: string): Promise<string>;
  ciGreen(sha: string): Promise<boolean>;
  merge(pr: number, headSha: string): Promise<string>;
  revert(sha: string): Promise<void>;
  productionStatus(sha: string, timeoutMs: number): Promise<'success' | 'failure' | 'timeout'>;
  dispatch(workflow: string, inputs: Record<string, string>): Promise<void>;
}

export interface GitHubOptions {
  appId: string; privateKey: string; repo: string;
  /** The harness-owned clone. Diffs, pushes, reverts and release checkouts happen only here. */
  harnessGitDir: string;
  /** The employee's clone. The harness reads it only with `git fetch`, and runs git in it only as `isolateAs`. */
  workDir: string;
  /** The Unix user the employee runs as. Unset (local runs, tests): git in workDir runs as the current user. */
  isolateAs?: string;
  /** Where git fetches and pushes. Default https://github.com/<repo>.git; tests use a local bare repo. */
  remoteUrl?: string;
  fetchFn?: typeof fetch; pollMs?: number; now?: () => number;
  httpTimeoutMs?: number; gitTimeoutMs?: number;
}

const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const GIT_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', LANG: 'C' };
const BRANCH = /^(?!-)(?!.*\.\.)(?!.*\/\/)(?!.*@\{)[A-Za-z0-9._/-]{1,100}$/;
const SHA = /^[0-9a-f]{7,40}$/;

function checkBranch(b: string): string {
  if (!BRANCH.test(b) || /(^|\/)\.|\.lock$|[/.]$/.test(b)) throw new Error(`Unsupported branch name: ${b.slice(0, 100)}`);
  return b;
}

/** Removes anything token- or key-shaped from text that may reach an employee or a log. */
export function redact(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join('***');
  return out
    .replace(/-----BEGIN [^-]*-----[\s\S]*?(-----END [^-]*-----|$)/g, '***key***')
    .replace(/gh[pousr]_[A-Za-z0-9]{4,}/g, 'gh*_***')
    .replace(/github_pat_[A-Za-z0-9_]{10,}/g, 'github_pat_***')
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '***jwt***')
    .replace(/(authorization:\s*(basic|bearer|token)\s+)\S+/gi, '$1***')
    .replace(/x-access-token:[^@\s]+/g, 'x-access-token:***');
}

/** Config for one git call, carried in the environment so values never appear in argv. */
function withConfig(env: Record<string, string>, pairs: [string, string][]): Record<string, string> {
  const out: Record<string, string> = { ...env, GIT_CONFIG_COUNT: String(pairs.length) };
  pairs.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  return out;
}

async function runGit(cmd: string, argv: string[], env: Record<string, string>, timeoutMs: number, secrets: () => string[]): Promise<string> {
  try {
    return (await exec(cmd, argv, { env, maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, killSignal: 'SIGKILL' })).stdout;
  } catch (e) {
    throw new Error(redact(`git failed: ${(e as Error).message}`, secrets()));
  }
}

/** git in the employee's clone: as `isolateAs` through sudo with an empty environment, or as the current user when unset. */
function workGit(workDir: string, isolateAs: string | undefined, timeoutMs: number, secrets: () => string[]) {
  const cfg = withConfig(GIT_ENV, [['safe.directory', '*']]);
  return (args: string[]) => {
    const argv = ['-C', workDir, ...GIT_SAFE, ...args];
    return isolateAs
      ? runGit('/usr/bin/sudo', sudoArgv(isolateAs, 'git', argv, [], cfg), { PATH: SAFE_PATH }, timeoutMs, secrets)
      : runGit('git', argv, { PATH: process.env.PATH ?? SAFE_PATH, ...cfg }, timeoutMs, secrets);
  };
}

function parseNumstatZ(out: string): ChangedFile[] {
  return out.split('\0').filter(Boolean).map(rec => {
    const [a, d, ...p] = rec.split('\t');
    return { path: p.join('\t'), additions: a === '-' ? 0 : Number(a), deletions: d === '-' ? 0 : Number(d) };
  });
}

export function realGitHub(o: GitHubOptions): GitHubPort {
  const f = o.fetchFn ?? fetch;
  const now = o.now ?? Date.now;
  const owner = o.repo.split('/')[0];
  const remote = o.remoteUrl ?? `https://github.com/${o.repo}.git`;
  const R = `/repos/${o.repo}`;
  const gitTimeout = o.gitTimeoutMs ?? 300_000;
  let token: { value: string; expires: number } | null = null;
  let minting: Promise<string> | null = null;
  const basic = (t: string) => Buffer.from(`x-access-token:${t}`).toString('base64');
  const secrets = () => (token ? [token.value, basic(token.value)] : []);
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

  const jwt = () => {
    const t = Math.floor(now() / 1000);
    const b64 = (x: object) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iat: t - 60, exp: t + 540, iss: o.appId })}`;
    return `${body}.${createSign('RSA-SHA256').update(body).sign(o.privateKey, 'base64url')}`;
  };

  async function api<T>(path: string, init: RequestInit = {}, bearer?: string, retried = false): Promise<T> {
    const auth = bearer ?? (await tok());
    let res: Response;
    try {
      res = await f(`https://api.github.com${path}`, {
        ...init,
        signal: AbortSignal.timeout(o.httpTimeoutMs ?? 30_000),
        headers: {
          accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
          authorization: `Bearer ${auth}`,
          ...(init.body ? { 'content-type': 'application/json' } : {}),
        },
      });
    } catch (e) {
      throw new Error(redact(`GitHub ${init.method ?? 'GET'} ${path}: ${String(e)}`, secrets()));
    }
    if (res.status === 401 && !bearer && !retried) { token = null; return api<T>(path, init, undefined, true); }
    if (!res.ok) throw new Error(redact(`GitHub ${init.method ?? 'GET'} ${path}: ${res.status} ${(await res.text()).slice(0, 300)}`, secrets()));
    return (res.status === 204 ? undefined : await res.json()) as T;
  }

  /** The installation token. Concurrent callers share one mint; it is renewed 5 minutes before it expires. */
  function tok(): Promise<string> {
    if (token && token.expires - now() > 5 * 60_000) return Promise.resolve(token.value);
    minting ??= (async () => {
      const j = jwt();
      const inst = await api<{ id: number }>(`${R}/installation`, {}, j);
      const t = await api<{ token: string; expires_at: string }>(`/app/installations/${inst.id}/access_tokens`, { method: 'POST' }, j);
      token = { value: t.token, expires: Date.parse(t.expires_at) };
      return t.token;
    })().finally(() => { minting = null; });
    return minting;
  }

  /** git in the harness-owned clone. auth=true hands git the token through the environment. */
  const hgit = async (args: string[], auth = false, extra: [string, string][] = []) => {
    const pairs: [string, string][] = [...extra];
    if (auth) pairs.push(['http.https://github.com/.extraheader', `AUTHORIZATION: basic ${basic(await tok())}`]);
    return runGit('git', ['-C', o.harnessGitDir, ...GIT_SAFE, ...args],
      withConfig({ PATH: process.env.PATH ?? SAFE_PATH, ...GIT_ENV }, pairs), gitTimeout, secrets);
  };
  const wgit = workGit(o.workDir, o.isolateAs, gitTimeout, secrets);
  const fetchMain = () => hgit(['fetch', '--quiet', '--no-tags', remote, '+refs/heads/main:refs/remotes/origin/main'], true);
  /** Copy the employee's HEAD into the harness clone. upload-pack runs no hooks of the repo it reads. */
  const snapshotWork = () => hgit(['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', o.workDir, '+HEAD:refs/company/work'],
    false, [['safe.directory', o.workDir]]);

  return {
    async currentBranch() {
      const b = (await wgit(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      return b === 'HEAD' ? b : checkBranch(b);
    },
    async localChanges() {
      const dirty = (await wgit(['status', '--porcelain'])).trim().length > 0;
      await fetchMain();
      await snapshotWork();
      const range = 'origin/main...refs/company/work';
      return {
        files: parseNumstatZ(await hgit(['diff', '--numstat', '--no-renames', '--no-ext-diff', '-z', range])),
        diff: await hgit(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', range]),
        dirty,
      };
    },
    async checkout(branch, create) {
      checkBranch(branch);
      await fetchMain();
      if (!create) await hgit(['fetch', '--quiet', '--no-tags', remote, `+refs/heads/${branch}:refs/remotes/origin/${branch}`], true);
      if (!existsSync(join(o.workDir, '.git'))) await wgit(['init', '--quiet']);
      const refs = ['main', ...(create ? [] : [branch])].map(b => `+refs/remotes/origin/${b}:refs/remotes/origin/${b}`);
      await wgit(['-c', 'protocol.file.allow=always', 'fetch', '--quiet', '--no-tags', o.harnessGitDir, ...refs]);
      await wgit(['checkout', '--quiet', '--force', '-B', branch, `origin/${create ? 'main' : branch}`, '--']);
    },
    async pushBranch(branch) {
      if (checkBranch(branch) === 'main') throw new Error('refusing to push main');
      await hgit(['rev-parse', '--verify', '--quiet', 'refs/company/work'])
        .catch(() => { throw new Error('Nothing to push: the work has not been inspected yet.'); });
      await hgit(['push', '--quiet', '--force', remote, `refs/company/work:refs/heads/${branch}`], true);
    },
    async openOrUpdatePr(branch, title, body) {
      checkBranch(branch);
      const open = await api<Array<{ number: number }>>(`${R}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`);
      if (open[0]) {
        await api(`${R}/pulls/${open[0].number}`, { method: 'PATCH', body: JSON.stringify({ title, body }) });
        return open[0].number;
      }
      const pr = await api<{ number: number }>(`${R}/pulls`, { method: 'POST', body: JSON.stringify({ title, body, head: branch, base: 'main' }) });
      return pr.number;
    },
    async prInfo(pr) {
      const p = await api<{ state: string; merged: boolean; head: { sha: string }; changed_files?: number }>(`${R}/pulls/${pr}`);
      const files: ChangedFile[] = [];
      let listed = 0;
      for (let page = 1; page <= 30; page++) {
        const batch = await api<Array<{ filename: string; previous_filename?: string; additions: number; deletions: number }>>(
          `${R}/pulls/${pr}/files?per_page=100&page=${page}`);
        listed += batch.length;
        for (const b of batch) {
          files.push({ path: b.filename, additions: b.additions, deletions: b.deletions });
          if (b.previous_filename) files.push({ path: b.previous_filename, additions: 0, deletions: 0 });
        }
        if (batch.length < 100) break;
      }
      if (p.changed_files != null && listed < p.changed_files)
        throw new Error(`PR #${pr} changes ${p.changed_files} files but only ${listed} could be listed.`);
      return { headSha: p.head.sha, state: p.merged ? 'merged' : (p.state as 'open' | 'closed'), files };
    },
    async checkoutPr(pr, headSha) {
      if (!/^[0-9a-f]{40}$/.test(headSha)) throw new Error(`Bad commit id: ${headSha.slice(0, 50)}`);
      await hgit(['fetch', '--quiet', '--no-tags', remote, `+refs/pull/${pr}/head:refs/company/pr`], true);
      const got = (await hgit(['rev-parse', 'refs/company/pr'])).trim();
      if (got !== headSha) throw new Error(`PR #${pr} moved to ${got.slice(0, 7)} during the release.`);
      await hgit(['checkout', '--quiet', '--force', '--detach', headSha, '--']);
      await hgit(['clean', '-ffdxq']);
      return o.harnessGitDir;
    },
    async ciGreen(sha) {
      const r = await api<{ check_runs: Array<{ status: string; conclusion: string | null }> }>(`${R}/commits/${sha}/check-runs?check_name=ci`);
      return r.check_runs.length > 0 && r.check_runs.every(c => c.status === 'completed' && c.conclusion === 'success');
    },
    async merge(pr, headSha) {
      const r = await api<{ sha: string }>(`${R}/pulls/${pr}/merge`, { method: 'PUT', body: JSON.stringify({ merge_method: 'squash', sha: headSha }) });
      return r.sha;
    },
    async revert(sha) {
      if (!SHA.test(sha)) throw new Error(`Bad commit id: ${sha.slice(0, 50)}`);
      await fetchMain();
      await hgit(['checkout', '--quiet', '--force', '-B', 'company-revert', 'origin/main', '--']);
      try {
        await hgit(['-c', 'user.name=Quad Company', '-c', 'user.email=quad-company@users.noreply.github.com', 'revert', '--no-edit', sha]);
      } catch (e) {
        await hgit(['revert', '--abort']).catch(() => {});
        throw e;
      }
      await hgit(['push', '--quiet', remote, 'HEAD:refs/heads/main'], true);
    },
    async productionStatus(sha, timeoutMs) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        try {
          const deps = await api<Array<{ id: number }>>(`${R}/deployments?sha=${sha}&environment=Production`);
          if (deps[0]) {
            const [st] = await api<Array<{ state: string }>>(`${R}/deployments/${deps[0].id}/statuses?per_page=1`);
            if (st?.state === 'success') return 'success';
            if (st && ['failure', 'error'].includes(st.state)) return 'failure';
          }
        } catch { /* a passing API error: keep polling until the deadline */ }
        await sleep(o.pollMs ?? 15_000);
      }
      return 'timeout';
    },
    async dispatch(workflow, inputs) {
      await api(`${R}/actions/workflows/${workflow}/dispatches`, { method: 'POST', body: JSON.stringify({ ref: 'main', inputs }) });
    },
  };
}

/** Local runs: git reads in the work clone, as the current user. Anything that needs GitHub throws, except dispatch, which logs. */
export function noGitHub(workDir: string): GitHubPort {
  const git = workGit(workDir, undefined, 120_000, () => []);
  const off = async (): Promise<never> => { throw new Error('GitHub is not configured in local mode'); };
  return {
    currentBranch: async () => (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim(),
    async localChanges() {
      return {
        files: parseNumstatZ(await git(['diff', '--numstat', '--no-renames', '--no-ext-diff', '-z', 'origin/main...HEAD'])),
        diff: await git(['diff', '--no-renames', '--no-ext-diff', '--no-textconv', 'origin/main...HEAD']),
        dirty: (await git(['status', '--porcelain'])).trim().length > 0,
      };
    },
    async checkout(branch, create) {
      checkBranch(branch);
      await git(['checkout', '--quiet', ...(create ? ['-B', branch, 'origin/main'] : [branch]), '--']);
    },
    pushBranch: off, openOrUpdatePr: off, prInfo: off, checkoutPr: off, ciGreen: off, merge: off, revert: off, productionStatus: off,
    async dispatch(workflow, inputs) { console.log(`[local] would start ${workflow}`, inputs); },
  };
}
```

- [ ] **Step 5: Change the fakes in `test/helpers.ts`**

Replace only the `fakeGitHub` function. Nothing else in `helpers.ts` changes. The changes: `pushBranch` refuses `main`, `openOrUpdatePr` logs the branch, `merge` logs `pr@sha`, and the new `checkoutPr` is added.

```ts
export function fakeGitHub(o: Partial<GitHubPort> = {}): GitHubPort & { calls: string[] } {
  const calls: string[] = [];
  const base: GitHubPort = {
    currentBranch: async () => 'w/1-test',
    localChanges: async () => ({ files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }], diff: '+const ok = 1;', dirty: false }),
    checkout: async (b, c) => { calls.push(`checkout ${b}${c ? ' new' : ''}`); },
    pushBranch: async (b) => {
      if (b === 'main') throw new Error('refusing to push main');
      calls.push(`push ${b}`);
    },
    openOrUpdatePr: async (b) => { calls.push(`pr ${b}`); return 7; },
    prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'src/app/PlannerPage.tsx', additions: 10, deletions: 2 }] }),
    checkoutPr: async (pr, sha) => { calls.push(`checkoutPr ${pr}@${sha}`); return '/tmp'; },
    ciGreen: async () => true,
    merge: async (pr, sha) => { calls.push(`merge ${pr}@${sha}`); return 'merged1'; },
    revert: async (s) => { calls.push(`revert ${s}`); },
    productionStatus: async () => 'success',
    dispatch: async (w) => { calls.push(`dispatch ${w}`); },
  };
  return Object.assign(base, o, { calls });
}
```

- [ ] **Step 6: Run the tests and confirm they pass**

Run: `npx vitest run && npx tsc --noEmit`
Expected: every test passes, including the 14 in `github.test.ts`. The Task 10 tests don't read `gh.calls`, so they pass unchanged.

- [ ] **Step 7: Commit**

```bash
git add company/harness/src/isolate.ts company/harness/src/github.ts company/harness/test/github.test.ts company/harness/test/helpers.ts
git commit -m "Company engine: safe harness git, worker isolation helpers, rename-aware diffs

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 10: Office actions, part 1: ideas, debate, decisions, plans, design

The business rules from handbook §4 and §5 live in plain functions, so they can be tested without the SDK. Task 12 wraps them as tools.

**Files:**
- Create: `company/harness/src/actions.ts`
- Test: `company/harness/test/actions-flow.test.ts`

**Interfaces:**
- Consumes: `Sql`, `GitHubPort`, `ChecksConfig`, `Role`, `enqueue`, `PRIORITY`, `roleIdOf`.
- Produces:
  - `Ctx = { sql; gh; cfg; roles: Map<string, Role>; employee: string; role: Role; release: (item: WorkItem, by: string) => Promise<string> }`
  - `class Refusal extends Error`
  - `getItem(ctx, id): Promise<WorkItem>`
  - `setStatus(ctx, text)`
  - `post(ctx, workItem: number | null, text)`
  - `readThread(ctx, workItem)` and `threadText(sql, workItem)`
  - `board(ctx)` and `boardText(sql)`
  - `setStage(ctx, id, stage, extra?)`, `advance(ctx, item)`, `refuse(msg): never`, `is(ctx, ...roles)`
  - `fileIdea(ctx, a: { title; problem; who; evidence; size; touches_data })`
  - `fileBug(ctx, a: { title; details })`
  - `argue(ctx, workItem, position)`
  - `decide(ctx, workItem, verdict: 'approve' | 'reject' | 'park', reason)`
  - `writePlan(ctx, workItem, a: { part: 'product'; plan; size; needs_design } | { part: 'technical'; plan })`
  - `writeDesign(ctx, workItem, design)`
  - `setRoadmap(ctx, text)`
  - `writeNotebook(ctx, text)`
  - `enqueueFor(ctx, role, j)`, which skips roles that don't exist yet

  Every action returns `Promise<string>`, the text shown to the employee.

- [ ] **Step 1: Write the failing tests**

`company/harness/test/actions-flow.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import * as A from '../src/actions.js';
import { loadChecks } from '../src/checks.js';
import type { Sql } from '../src/db.js';

let sql: Sql;
const cfgP = loadChecks();
const as = async (employee: string): Promise<A.Ctx> => ({ sql, gh: fakeGitHub(), cfg: await cfgP, roles: ALL_ROLES, employee,
  role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released' });
const jobs = () => sql.q<{ role: string; kind: string; employee: string | null }>("select role, kind, employee from jobs where state = 'queued' order by id");

beforeEach(async () => { sql = await freshNotebook(); });

describe('ideas and debate', () => {
  it('filing an idea opens a debate with the right people', async () => {
    const msg = await A.fileIdea(await as('user-tester'), { title: 'Deadline reminders', problem: 'Students miss deadlines', who: 'students', evidence: 'Weekly test: missed 2 of 5', size: 'medium', touches_data: true });
    expect(msg).toMatch(/#1/);
    expect((await jobs()).map(j => j.role)).toEqual(['devils-advocate', 'product-manager', 'architect', 'product-designer', 'counsel']);
    const [w] = await sql.q<{ stage: string; author: string }>('select stage, author from work_items');
    expect(w).toEqual({ stage: 'debate', author: 'user-tester' });
  });

  it("the devil's advocate gets a rebuttal from the author, and nobody argues more than twice", async () => {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size: 'small', touches_data: false });
    const da = await as('devils-advocate');
    await A.argue(da, 1, 'Students already get email reminders.');
    expect((await jobs()).at(-1)).toEqual({ role: 'user-tester', kind: 'rebuttal', employee: 'user-tester' });
    await A.argue(da, 1, 'Second point.');
    await expect(A.argue(da, 1, 'Third point.')).rejects.toThrow(A.Refusal);
  });

  it('only the CEO decides ideas; approval sends it to planning with a logged reason', async () => {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size: 'small', touches_data: false });
    await expect(A.decide(await as('product-manager'), 1, 'approve', 'r')).rejects.toThrow(A.Refusal);
    await A.decide(await as('ceo'), 1, 'approve', 'Clear evidence from testing.');
    const [w] = await sql.q<{ stage: string }>('select stage from work_items');
    expect(w.stage).toBe('plan');
    const [d] = await sql.q<{ what: string; why: string }>('select what, why from decisions');
    expect(d).toEqual({ what: 'approve #1', why: 'Clear evidence from testing.' });
    expect((await jobs()).at(-1)).toMatchObject({ role: 'product-manager', kind: 'plan' });
  });

  it('bugs skip debate and the product manager may decide them', async () => {
    await A.fileBug(await as('site-watcher'), { title: 'Planner crashes', details: 'TypeError on load' });
    expect((await jobs())[0]).toMatchObject({ role: 'product-manager', kind: 'triage' });
    await A.decide(await as('product-manager'), 1, 'approve', 'Real crash.');
    const [w] = await sql.q<{ stage: string }>('select stage from work_items');
    expect(w.stage).toBe('plan');
  });
});

describe('plans and design', () => {
  async function approved(size: 'small' | 'medium') {
    await A.fileIdea(await as('user-tester'), { title: 't', problem: 'p', who: 'w', evidence: 'e', size, touches_data: false });
    await A.decide(await as('ceo'), 1, 'approve', 'ok');
    await sql.q("update jobs set state = 'done'");
  }

  it('a small plan without design goes straight to build', async () => {
    await approved('small');
    await A.writePlan(await as('product-manager'), 1, { part: 'product', plan: 'Done when X.', size: 'small', needs_design: false });
    expect(await jobs()).toEqual([{ role: 'engineer', kind: 'build', employee: null }]);
  });

  it('a medium plan goes to the architect, then to design', async () => {
    await approved('medium');
    await A.writePlan(await as('product-manager'), 1, { part: 'product', plan: 'Done when X.', size: 'medium', needs_design: true });
    expect((await jobs()).map(j => j.kind)).toEqual(['tech-plan']);
    await sql.q("update jobs set state = 'done'");
    await A.writePlan(await as('architect'), 1, { part: 'technical', plan: 'Add a table.' });
    expect((await jobs()).map(j => `${j.role}:${j.kind}`)).toEqual(['product-designer:design']);
    await A.writeDesign(await as('product-designer'), 1, 'A card on the dashboard.');
    expect((await jobs()).at(-1)).toMatchObject({ role: 'design-critic', kind: 'check:design' });
  });

  it('notebooks are capped at 2,000 words', async () => {
    await expect(A.writeNotebook(await as('ceo'), 'word '.repeat(2001))).rejects.toThrow(A.Refusal);
    await A.writeNotebook(await as('ceo'), 'Remember the roadmap.');
    const [n] = await sql.q<{ body: string }>("select body from notebooks where employee = 'ceo'");
    expect(n.body).toBe('Remember the roadmap.');
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/actions-flow.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `actions.ts` (part 1)**

`company/harness/src/actions.ts`:

```ts
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import type { Role } from './roles.js';
import { roleIdOf } from './roles.js';
import { enqueue, PRIORITY } from './jobs.js';
import type { WorkItem } from './types.js';

export interface Ctx {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>;
  employee: string; role: Role;
  release: (item: WorkItem, by: string) => Promise<string>;
}

export class Refusal extends Error {}
export const refuse = (msg: string): never => { throw new Refusal(msg); };
export const is = (ctx: Ctx, ...roles: string[]) => roles.includes(ctx.role.id);

export async function enqueueFor(ctx: Ctx, role: string, j: { kind: string; priority: number; work_item?: number | null; employee?: string | null; note?: string; not_before?: Date }) {
  if (!ctx.roles.has(role)) return null;
  return enqueue(ctx.sql, { role, ...j });
}

export async function getItem(ctx: Ctx, id: number): Promise<WorkItem> {
  const [w] = await ctx.sql.q<WorkItem>('select * from work_items where id = $1', [id]);
  return w ?? refuse(`There is no work item #${id}.`);
}

export async function setStage(ctx: Ctx, id: number, stage: WorkItem['stage'], extra: Record<string, unknown> = {}) {
  const cols = Object.keys(extra);
  const sets = cols.map((c, i) => `${c} = $${i + 3}`).join(', ');
  await ctx.sql.q(`update work_items set stage = $2, updated_at = now()${sets ? ', ' + sets : ''} where id = $1`, [id, stage, ...cols.map(c => extra[c])]);
}

export async function setStatus(ctx: Ctx, text: string) {
  await ctx.sql.q('update employees set status_line = $2 where id = $1', [ctx.employee, text.slice(0, 140)]);
  return 'Status updated.';
}

export async function post(ctx: Ctx, workItem: number | null, text: string, kind: 'note' | 'argument' | 'summary' | 'alert' = 'note') {
  if (workItem != null) await getItem(ctx, workItem);
  await ctx.sql.q('insert into messages (work_item, author, kind, body) values ($1,$2,$3,$4)', [workItem, ctx.employee, kind, text]);
  return 'Posted.';
}

export async function threadText(sql: Sql, workItem: number) {
  const rows = await sql.q<{ author: string; kind: string; body: string; created_at: Date }>(
    'select author, kind, body, created_at from (select * from messages where work_item = $1 order by id desc limit 40) m order by created_at', [workItem]);
  return rows.map(r => `[${r.created_at.toISOString().slice(0, 16)}] ${r.author} (${r.kind}): ${r.body}`).join('\n\n') || 'No messages yet.';
}
export const readThread = (ctx: Ctx, workItem: number) => threadText(ctx.sql, workItem);

export async function boardText(sql: Sql) {
  const rows = await sql.q<{ id: number; stage: string; kind: string; title: string; owner: string | null }>(
    "select id, stage, kind, title, owner from work_items where stage not in ('released','rejected') order by stage, id");
  return rows.map(r => `#${r.id} [${r.stage}] ${r.kind}: ${r.title}${r.owner ? ` (owner ${r.owner})` : ''}`).join('\n') || 'Nothing open.';
}
export const board = (ctx: Ctx) => boardText(ctx.sql);

export async function fileIdea(ctx: Ctx, a: { title: string; problem: string; who: string; evidence: string; size: 'small' | 'medium' | 'large'; touches_data: boolean }) {
  const body = `**Problem:** ${a.problem}\n\n**Who it helps:** ${a.who}\n\n**Evidence:** ${a.evidence}\n\n**Rough size:** ${a.size}`;
  const [w] = await ctx.sql.q<{ id: number }>(
    "insert into work_items (kind, title, body, stage, author, size, touches_data) values ('idea',$1,$2,'debate',$3,$4,$5) returning id",
    [a.title, body, ctx.employee, a.size, a.touches_data]);
  const panel = ['devils-advocate', 'product-manager', 'architect', 'product-designer', ...(a.touches_data ? ['counsel'] : [])];
  for (const r of panel.filter(r => r !== ctx.role.id)) await enqueueFor(ctx, r, { kind: 'debate', priority: PRIORITY.debate, work_item: w.id });
  return `Filed idea #${w.id}. The debate has started.`;
}

export async function fileBug(ctx: Ctx, a: { title: string; details: string }) {
  const [w] = await ctx.sql.q<{ id: number }>(
    "insert into work_items (kind, title, body, stage, author, size) values ('bug',$1,$2,'decided',$3,'small') returning id",
    [a.title, a.details, ctx.employee]);
  await enqueueFor(ctx, 'product-manager', { kind: 'triage', priority: PRIORITY.fix, work_item: w.id });
  return `Filed bug #${w.id}. The product manager will triage it.`;
}

export async function argue(ctx: Ctx, workItem: number, position: string) {
  const w = await getItem(ctx, workItem);
  if (w.stage !== 'debate') refuse(`#${w.id} is not being debated (stage: ${w.stage}).`);
  const [{ n }] = await ctx.sql.q<{ n: number }>(
    "select count(*)::int as n from messages where work_item = $1 and author = $2 and kind = 'argument'", [workItem, ctx.employee]);
  if (n >= 2) refuse('You have already argued twice on this pitch. The CEO decides next.');
  await post(ctx, workItem, position, 'argument');
  if (is(ctx, 'devils-advocate') && n === 0 && w.author !== ctx.employee && ctx.roles.has(roleIdOf(w.author)))
    await enqueueFor(ctx, roleIdOf(w.author), { kind: 'rebuttal', priority: PRIORITY.debate, work_item: w.id, employee: w.author });
  return 'Argument recorded.';
}

export async function decide(ctx: Ctx, workItem: number, verdict: 'approve' | 'reject' | 'park', reason: string) {
  const w = await getItem(ctx, workItem);
  const ceo = is(ctx, 'ceo') && ['debate', 'parked', 'decided'].includes(w.stage);
  const pmBug = is(ctx, 'product-manager') && w.kind === 'bug' && w.stage === 'decided';
  if (!ceo && !pmBug) refuse(is(ctx, 'product-manager') ? 'You decide bug fixes only. The CEO decides ideas.' : `You can't decide #${w.id} now.`);
  if (!reason.trim()) refuse('Give a reason.');
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)', [w.id, ctx.employee, `${verdict} #${w.id}`, reason]);
  await post(ctx, w.id, `Decision: ${verdict}. ${reason}`, 'summary');
  if (verdict === 'approve') {
    await setStage(ctx, w.id, 'plan');
    await enqueueFor(ctx, 'product-manager', { kind: 'plan', priority: PRIORITY.work, work_item: w.id });
  } else await setStage(ctx, w.id, verdict === 'reject' ? 'rejected' : 'parked');
  return `#${w.id}: ${verdict}.`;
}

export async function advance(ctx: Ctx, w: WorkItem) {
  if (w.needs_design) {
    await setStage(ctx, w.id, 'design');
    await enqueueFor(ctx, 'product-designer', { kind: 'design', priority: PRIORITY.work, work_item: w.id });
    return 'Plan complete. It goes to design next.';
  }
  await setStage(ctx, w.id, 'build');
  await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id });
  return 'Plan complete. It goes to an engineer next.';
}

export async function writePlan(ctx: Ctx, workItem: number,
  a: { part: 'product'; plan: string; size: 'small' | 'medium' | 'large'; needs_design: boolean } | { part: 'technical'; plan: string }) {
  const w = await getItem(ctx, workItem);
  if (w.stage !== 'plan') refuse(`#${w.id} is not in planning (stage: ${w.stage}).`);
  if (a.part === 'product') {
    if (!is(ctx, 'product-manager')) refuse('Only the product manager writes the product plan.');
    await ctx.sql.q('update work_items set plan = $2, size = $3, needs_design = $4, updated_at = now() where id = $1', [w.id, a.plan, a.size, a.needs_design]);
    if (a.size !== 'small' && ctx.roles.has('architect')) {
      await enqueueFor(ctx, 'architect', { kind: 'tech-plan', priority: PRIORITY.work, work_item: w.id });
      return 'Product plan saved. The architect plans how to build it next.';
    }
    return advance(ctx, { ...w, needs_design: a.needs_design });
  }
  if (!is(ctx, 'architect')) refuse('Only the architect writes the technical plan.');
  await ctx.sql.q('update work_items set tech_plan = $2, updated_at = now() where id = $1', [w.id, a.plan]);
  return advance(ctx, w);
}

export async function writeDesign(ctx: Ctx, workItem: number, design: string) {
  const w = await getItem(ctx, workItem);
  if (!is(ctx, 'product-designer')) refuse('Only the product designer writes designs.');
  if (w.stage !== 'design') refuse(`#${w.id} is not in design (stage: ${w.stage}).`);
  await ctx.sql.q('update work_items set design = $2, updated_at = now() where id = $1', [w.id, design]);
  await enqueueFor(ctx, 'design-critic', { kind: 'check:design', priority: PRIORITY.check, work_item: w.id, note: 'Critique the design draft (not code).' });
  return 'Design saved. The design critic reviews it next.';
}

export async function setRoadmap(ctx: Ctx, text: string) {
  if (!is(ctx, 'ceo')) refuse('Only the CEO sets the roadmap.');
  await ctx.sql.q('update roadmap set body = $1, updated_at = now() where id = 1', [text]);
  return 'Roadmap updated.';
}

export async function writeNotebook(ctx: Ctx, text: string) {
  if (text.split(/\s+/).filter(Boolean).length > 2000) refuse('Keep your notebook under 2,000 words. Summarise older notes.');
  await ctx.sql.q(
    'insert into notebooks (employee, body) values ($1,$2) on conflict (employee) do update set body = excluded.body, updated_at = now()',
    [ctx.employee, text]);
  return 'Notebook saved.';
}
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run test/actions-flow.test.ts && npx tsc --noEmit`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add company/harness/src/actions.ts company/harness/test/actions-flow.test.ts
git commit -m "Company engine: office actions for ideas, debate, plans and design

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 11: Office actions, part 2: changes, reviews, contests, release

**Files:**
- Modify: `company/harness/src/actions.ts` (append)
- Create: `company/harness/src/release.ts`
- Test: `company/harness/test/actions-change.test.ts`, `company/harness/test/release.test.ts`

**Interfaces:**
- Consumes: everything from Task 10, plus `owedChecks`, `checkStatus`, `allPassed`, `checkOwner`, `touchesLocked` and `CheckState` from `checks.ts`.
- Produces these actions:
  - `findSecrets(diff: string): string[]`
  - `itemText(sql, id): Promise<string>` and `describeItem(ctx, id)`
  - `evaluate(ctx, w: WorkItem): Promise<Record<string, CheckState>>`, which queues missing check jobs and the release
  - `openChange(ctx, a: { work_item?: number; title: string; summary: string })`
  - `submitReview(ctx, workItem, check, verdict: 'pass' | 'block', findings: { where; why; fix }[])`
  - `contest(ctx, reviewId, findingIndex, argument)`
  - `ruleOnFinding(ctx, reviewId, findingIndex, ruling: 'upheld' | 'narrowed' | 'refuted', note)`
  - `release(ctx, workItem)`

  It also produces, from `release.ts`:
  - `ReleaseDeps = { sql; gh; cfg; liveUrl: string; applyMigrations: (dir: string) => Promise<void>; fetchFn?: typeof fetch; deployTimeoutMs?: number }`. There is no repo folder: the release reads and applies migrations from `gh.checkoutPr(pr, headSha)`, a harness-owned clone of the PR head, never from the employee's clone.
  - `makeRelease(d: ReleaseDeps): (w: WorkItem, by: string) => Promise<string>`
  - `DESTRUCTIVE_SQL`

- [ ] **Step 1: Write the failing action tests**

`company/harness/test/actions-change.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import * as A from '../src/actions.js';
import { loadChecks } from '../src/checks.js';
import type { Sql } from '../src/db.js';
import type { GitHubPort } from '../src/github.js';

let sql: Sql;
let gh: ReturnType<typeof fakeGitHub>;
const cfgP = loadChecks();
const as = async (employee: string, g: GitHubPort = gh): Promise<A.Ctx> => ({ sql, gh: g, cfg: await cfgP, roles: ALL_ROLES, employee,
  role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released' });
const queued = async () => (await sql.q<{ role: string; kind: string; employee: string | null }>("select role, kind, employee from jobs where state = 'queued' order by id"))
  .map(j => `${j.role}:${j.kind}${j.employee ? '@' + j.employee : ''}`);
const block = [{ where: 'src/app/PlannerPage.tsx:12', why: 'Crashes when the list is empty', fix: 'Guard the empty case' }];

beforeEach(async () => {
  sql = await freshNotebook();
  gh = fakeGitHub();
  await sql.q("insert into work_items (kind, title, stage, author, owner, branch) values ('idea','Planner tweak','build','ceo','engineer-1','w/1-test')");
});

describe('open_change', () => {
  it('pushes, opens the PR and queues every owed check', async () => {
    const msg = await A.openChange(await as('engineer-1'), { work_item: 1, title: 'Planner tweak', summary: 'Small fix.' });
    expect(msg).toMatch(/PR #7/);
    expect(gh.calls).toEqual(['push w/1-test', 'pr w/1-test']);
    expect(await queued()).toEqual(['code-reviewer:check:code-review', 'qa-tester:check:tests']);
    const [w] = await sql.q<{ stage: string; pr: number }>('select stage, pr from work_items');
    expect(w).toEqual({ stage: 'checks', pr: 7 });
  });

  it('refuses uncommitted work, locked files, secrets and other people\'s items', async () => {
    const dirty = fakeGitHub({ localChanges: async () => ({ files: [{ path: 'a.ts', additions: 1, deletions: 0 }], diff: '', dirty: true }) });
    await expect(A.openChange(await as('engineer-1', dirty), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/Commit/);
    const locked = fakeGitHub({ localChanges: async () => ({ files: [{ path: '.github/workflows/ci.yml', additions: 1, deletions: 0 }], diff: '', dirty: false }) });
    await expect(A.openChange(await as('engineer-1', locked), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/locked/);
    const secret = fakeGitHub({ localChanges: async () => ({ files: [{ path: 'src/x.ts', additions: 1, deletions: 0 }], diff: 'diff --git a/src/x.ts b/src/x.ts\n+++ b/src/x.ts\n+const k = "sk-ant-api03-abcdefghijklmnop";', dirty: false }) });
    await expect(A.openChange(await as('engineer-1', secret), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/src\/x\.ts/);
    const elsewhere = fakeGitHub({ currentBranch: async () => 'w/9-other' });
    await expect(A.openChange(await as('engineer-1', elsewhere), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/w\/1-test/);
    await expect(A.openChange(await as('engineer-2'), { work_item: 1, title: 't', summary: 's' })).rejects.toThrow(/engineer-1/);
    expect(gh.calls).toEqual([]);
  });
});

describe('reviews', () => {
  beforeEach(async () => { await A.openChange(await as('engineer-1'), { work_item: 1, title: 't', summary: 's' }); });

  it('when every owed check passes, the release is queued', async () => {
    await A.submitReview(await as('code-reviewer'), 1, 'code-review', 'pass', []);
    expect(await queued()).not.toContain('release-manager:release');
    await A.submitReview(await as('qa-tester'), 1, 'tests', 'pass', []);
    expect(await queued()).toContain('release-manager:release');
  });

  it('only the owner of a check can submit it, and a block needs findings', async () => {
    await expect(A.submitReview(await as('code-reviewer'), 1, 'tests', 'pass', [])).rejects.toThrow(A.Refusal);
    await expect(A.submitReview(await as('code-reviewer'), 1, 'code-review', 'block', [])).rejects.toThrow(/findings/);
  });

  it('a block sends the change back to its builder; the third block goes to arbitration', async () => {
    const cr = await as('code-reviewer');
    await A.submitReview(cr, 1, 'code-review', 'block', block);
    expect(await queued()).toContain('engineer:fix@engineer-1');
    await sql.q("update jobs set state = 'done'");
    await A.submitReview(cr, 1, 'code-review', 'block', block);
    await sql.q("update jobs set state = 'done'");
    await A.submitReview(cr, 1, 'code-review', 'block', block);
    expect(await queued()).toContain('architect:arbitrate');
    expect(await queued()).not.toContain('engineer:fix@engineer-1');
  });

  it('a contested finding that is refuted stops blocking', async () => {
    await A.submitReview(await as('qa-tester'), 1, 'tests', 'pass', []);
    await A.submitReview(await as('code-reviewer'), 1, 'code-review', 'block', block);
    await sql.q("update jobs set state = 'done'");
    await A.contest(await as('engineer-1'), 2, 0, 'The list can never be empty here: see line 4.');
    expect(await queued()).toEqual(['devils-advocate:contest']);
    await A.ruleOnFinding(await as('devils-advocate'), 2, 0, 'refuted', 'Line 4 guarantees one item.');
    expect(await queued()).toContain('release-manager:release');
    const [d] = await sql.q<{ what: string }>('select what from decisions');
    expect(d.what).toBe('refuted finding 1 of review #2');
  });

  it('only the release manager can release', async () => {
    await expect(A.release(await as('engineer-1'), 1)).rejects.toThrow(A.Refusal);
    expect(await A.release(await as('release-manager'), 1)).toBe('released');
  });
});

describe('design critique', () => {
  it('approving a design draft moves the item to build', async () => {
    await sql.q("update work_items set stage = 'design', owner = null, branch = null where id = 1");
    await A.submitReview(await as('design-critic'), 1, 'design', 'pass', []);
    const [w] = await sql.q<{ stage: string }>('select stage from work_items');
    expect(w.stage).toBe('build');
    expect(await queued()).toEqual(['engineer:build']);
  });
});
```

- [ ] **Step 2: Write the failing release tests**

`company/harness/test/release.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook, fakeGitHub } from './helpers.js';
import { makeRelease } from '../src/release.js';
import { loadChecks } from '../src/checks.js';
import { Refusal } from '../src/actions.js';
import type { Sql } from '../src/db.js';
import type { WorkItem } from '../src/types.js';

let sql: Sql;
const okFetch = (async () => new Response('<div id="root"></div>', { status: 200 })) as typeof fetch;
const item = async () => (await sql.q<WorkItem>('select * from work_items where id = 1'))[0];
const passAll = async () => {
  for (const c of ['code-review', 'tests'])
    await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
};
const deps = async (gh = fakeGitHub(), extra = {}) => ({ sql, gh, cfg: await loadChecks(), liveUrl: 'https://quad.example',
  applyMigrations: async () => {}, fetchFn: okFetch, deployTimeoutMs: 10, ...extra });
/** A harness checkout of a PR head holding one migration file. */
const prHead = async (name: string, text: string | null, linkTo?: string) => {
  const dir = await mkdtemp(join(tmpdir(), 'rel-'));
  await mkdir(join(dir, 'supabase/migrations'), { recursive: true });
  if (linkTo) await symlink(linkTo, join(dir, 'supabase/migrations', name));
  else if (text != null) await writeFile(join(dir, 'supabase/migrations', name), text);
  return dir;
};
const migrationPr = (name: string, dir: string, log: string[] = []) => fakeGitHub({
  prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: `supabase/migrations/${name}`, additions: 1, deletions: 0 }] }),
  checkoutPr: async (pr, sha) => { log.push(`checkoutPr ${pr}@${sha}`); return dir; },
});
const passMigrationChecks = async () => {
  for (const c of ['code-review', 'tests', 'security', 'legal'])
    await sql.q("insert into reviews (work_item, check_name, reviewer, verdict, commit_sha) values (1,$1,'x','pass','sha1')", [c]);
};

beforeEach(async () => {
  sql = await freshNotebook();
  await sql.q("insert into work_items (kind, title, stage, author, owner, branch, pr) values ('idea','t','checks','ceo','engineer-1','w/1-t',7)");
});

describe('release', () => {
  it('refuses until every owed check has passed on the current commit', async () => {
    await expect(makeRelease(await deps())(await item(), 'release-manager')).rejects.toThrow(/code-review waiting/);
  });

  it('merges, checks the live site and queues a look back', async () => {
    await passAll();
    const gh = fakeGitHub();
    expect(await makeRelease(await deps(gh))(await item(), 'release-manager')).toMatch(/Released #1/);
    expect(gh.calls).toEqual(['merge 7@sha1']);
    expect((await item()).stage).toBe('released');
    const [j] = await sql.q<{ kind: string; employee: string }>('select kind, employee from jobs');
    expect(j).toEqual({ kind: 'look-back', employee: 'engineer-1' });
  });

  it('waits for CI by queueing its own retry', async () => {
    await passAll();
    const gh = fakeGitHub({ ciGreen: async () => false });
    expect(await makeRelease(await deps(gh))(await item(), 'release-manager')).toMatch(/retry/);
    expect(gh.calls).toEqual([]);
    const [j] = await sql.q<{ kind: string; later: boolean }>("select kind, not_before > now() + interval '5 minutes' as later from jobs");
    expect(j).toEqual({ kind: 'release', later: true });
  });

  it('reverts and sends the work back when the deploy fails', async () => {
    await passAll();
    const gh = fakeGitHub({ productionStatus: async () => 'failure' });
    expect(await makeRelease(await deps(gh))(await item(), 'release-manager')).toMatch(/reverted/);
    expect(gh.calls).toEqual(['merge 7@sha1', 'revert merged1']);
    expect((await item()).stage).toBe('build');
    const [j] = await sql.q<{ kind: string }>('select kind from jobs');
    expect(j.kind).toBe('fix');
  });

  it('refuses destructive migrations and locked files', async () => {
    await passMigrationChecks();
    const mig = migrationPr('2027_x.sql', await prHead('2027_x.sql', 'DROP TABLE essays;'));
    await expect(makeRelease(await deps(mig))(await item(), 'release-manager')).rejects.toThrow(/only add/);
    expect(mig.calls).toEqual([]);
    const locked = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [{ path: 'company/harness/src/shift.ts', additions: 1, deletions: 0 }] }) });
    await expect(makeRelease(await deps(locked))(await item(), 'release-manager')).rejects.toThrow(Refusal);
  });

  it('refuses a locked file that was renamed away, because GitHub lists both paths', async () => {
    const moved = fakeGitHub({ prInfo: async () => ({ headSha: 'sha1', state: 'open', files: [
      { path: 'company/other/shift.ts', additions: 0, deletions: 0 }, { path: 'company/harness/src/shift.ts', additions: 0, deletions: 0 }] }) });
    await expect(makeRelease(await deps(moved))(await item(), 'release-manager')).rejects.toThrow(/company\/harness\/src\/shift\.ts/);
  });

  it('reads and applies migrations from the harness checkout of the PR head', async () => {
    await passMigrationChecks();
    const dir = await prHead('2027_x.sql', 'create table notes (id int);');
    const log: string[] = [];
    const gh = migrationPr('2027_x.sql', dir, log);
    const applied: string[] = [];
    expect(await makeRelease(await deps(gh, { applyMigrations: async (d: string) => { applied.push(d); } }))(await item(), 'release-manager'))
      .toMatch(/Released #1/);
    expect(log).toEqual(['checkoutPr 7@sha1']);
    expect(applied).toEqual([dir]);
    expect(gh.calls).toEqual(['merge 7@sha1']);
  });

  it('refuses a migration that is a link', async () => {
    await passMigrationChecks();
    const gh = migrationPr('2027_y.sql', await prHead('2027_y.sql', null, '/etc/passwd'));
    await expect(makeRelease(await deps(gh))(await item(), 'release-manager')).rejects.toThrow(/regular file/);
  });
});
```

- [ ] **Step 3: Run both and confirm they fail**

Run: `npx vitest run test/actions-change.test.ts test/release.test.ts`
Expected: FAIL, because `openChange` and `../src/release.js` are missing.

- [ ] **Step 4: Append the change actions to `actions.ts`**

Add this import line at the top of `company/harness/src/actions.ts`, next to the existing imports:

```ts
import { owedChecks, checkStatus, allPassed, checkOwner, touchesLocked, type CheckState } from './checks.js';
import type { Review, Finding } from './types.js';
```

Then append:

```ts
const SECRET_PATTERNS = [
  /sk-ant-[A-Za-z0-9_-]{10,}/, /sk_(live|test)_[A-Za-z0-9]{10,}/, /gh[pousr]_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/,
  /sb_secret_[A-Za-z0-9_-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /AIza[0-9A-Za-z_-]{30,}/,
  /eyJ[A-Za-z0-9_-]{20,}\.eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, /postgres(ql)?:\/\/[^:\s/]+:[^@\s]+@/,
];

/** Added lines in a unified diff that look like secrets, as "file: pattern". */
export function findSecrets(diff: string): string[] {
  const hits: string[] = [];
  let file = '?';
  for (const line of diff.split('\n')) {
    if (line.startsWith('+++ b/')) { file = line.slice(6); continue; }
    if (!line.startsWith('+') || line.startsWith('+++')) continue;
    for (const re of SECRET_PATTERNS) if (re.test(line)) { hits.push(`${file}: ${re.source.slice(0, 20)}…`); break; }
  }
  return hits;
}

export async function itemText(sql: Sql, id: number): Promise<string> {
  const [w] = await sql.q<WorkItem>('select * from work_items where id = $1', [id]);
  if (!w) return `There is no work item #${id}.`;
  const reviews = await sql.q<Review>(
    'select distinct on (check_name) * from reviews where work_item = $1 order by check_name, id desc', [id]);
  const parts = [
    `#${w.id} ${w.title}`,
    `Kind: ${w.kind}. Stage: ${w.stage}. Size: ${w.size ?? 'unknown'}. Author: ${w.author}. Owner: ${w.owner ?? 'none'}.`,
    w.branch ? `Branch: ${w.branch}${w.pr ? `, PR #${w.pr}` : ''}.` : '',
    `## Pitch / details\n${w.body}`,
    w.plan ? `## Product plan\n${w.plan}` : '',
    w.tech_plan ? `## Technical plan\n${w.tech_plan}` : '',
    w.design ? `## Design\n${w.design}` : '',
    reviews.length ? `## Latest review per check\n${reviews.map(r =>
      `- Review #${r.id} ${r.check_name}: ${r.verdict} by ${r.reviewer} on ${r.commit_sha.slice(0, 7)}${r.findings.map((f: Finding, i: number) =>
        `\n  ${i + 1}. ${f.where}: ${f.why} Fix: ${f.fix}${f.ruling ? ` [${f.ruling}: ${f.ruling_note ?? ''}]` : ''}`).join('')}`).join('\n')}` : '',
  ];
  return parts.filter(Boolean).join('\n\n');
}
export const describeItem = (ctx: Ctx, id: number) => itemText(ctx.sql, id);

async function openJob(ctx: Ctx, workItem: number, kind: string) {
  return (await ctx.sql.q("select 1 from jobs where work_item = $1 and kind = $2 and state in ('queued','running') limit 1", [workItem, kind])).length > 0;
}

export async function evaluate(ctx: Ctx, w: WorkItem): Promise<Record<string, CheckState>> {
  const info = await ctx.gh.prInfo(w.pr!);
  const reviews = await ctx.sql.q<Review>('select * from reviews where work_item = $1', [w.id]);
  const st = checkStatus(owedChecks(info.files, ctx.cfg), reviews, info.headSha);
  for (const [check, s] of Object.entries(st))
    if (s === 'waiting' && !(await openJob(ctx, w.id, `check:${check}`)))
      await enqueueFor(ctx, checkOwner(check, ctx.cfg), { kind: `check:${check}`, priority: PRIORITY.check, work_item: w.id });
  if (allPassed(st) && !(await openJob(ctx, w.id, 'release')))
    await enqueueFor(ctx, 'release-manager', { kind: 'release', priority: PRIORITY.release, work_item: w.id });
  return st;
}

export async function openChange(ctx: Ctx, a: { work_item?: number; title: string; summary: string }) {
  if (!is(ctx, 'engineer', 'hr-lead', 'chief-of-staff')) refuse('Only builders open changes.');
  const branch = await ctx.gh.currentBranch();
  if (branch === 'main' || branch === 'HEAD') refuse('Work on a branch, not main.');
  const local = await ctx.gh.localChanges();
  if (local.dirty) refuse('Commit your work first (git add, then git commit).');
  if (!local.files.length) refuse('There are no committed changes to publish.');
  const locked = touchesLocked(local.files);
  if (locked.length) refuse(`These files are locked: ${locked.join(', ')}. Undo those changes.`);
  const secrets = findSecrets(local.diff);
  if (secrets.length) refuse(`This looks like a secret: ${secrets.join('; ')}. Remove it and rewrite your commits so it never reaches GitHub.`);
  let w: WorkItem;
  if (a.work_item != null) {
    w = await getItem(ctx, a.work_item);
    if (!['build', 'checks'].includes(w.stage)) refuse(`#${w.id} is not being built (stage: ${w.stage}).`);
    if (w.owner && w.owner !== ctx.employee) refuse(`#${w.id} belongs to ${w.owner}.`);
    if (w.branch && w.branch !== branch) refuse(`#${w.id} is built on ${w.branch}, but ${branch} is checked out.`);
  } else {
    [w] = await ctx.sql.q<WorkItem>(
      "insert into work_items (kind, title, body, stage, author, owner, size) values ('change',$1,$2,'build',$3,$3,'small') returning *",
      [a.title, a.summary, ctx.employee]);
  }
  await ctx.gh.pushBranch(branch);
  const pr = await ctx.gh.openOrUpdatePr(branch, `#${w.id} ${a.title}`, `${a.summary}\n\nWork item #${w.id}, built by ${ctx.employee}. Opened by Quad Company.`);
  await setStage(ctx, w.id, 'checks', { owner: ctx.employee, branch, pr });
  const st = await evaluate(ctx, { ...w, owner: ctx.employee, branch, pr, stage: 'checks' });
  return `PR #${pr} is open for #${w.id}. Checks owed: ${Object.keys(st).join(', ') || 'none'}.`;
}

const ARBITER: Record<string, string> = { 'code-review': 'architect', security: 'architect', tests: 'architect' };

async function blockCount(ctx: Ctx, workItem: number, check: string) {
  const [{ n }] = await ctx.sql.q<{ n: number }>(
    "select count(*)::int as n from reviews where work_item = $1 and check_name = $2 and verdict = 'block'", [workItem, check]);
  return n;
}

async function arbitrate(ctx: Ctx, w: WorkItem, check: string, reviewId: number) {
  const who = ARBITER[check] ?? 'ceo';
  await enqueueFor(ctx, who, { kind: 'arbitrate', priority: PRIORITY.fix, work_item: w.id, note: `Three rounds on ${check}. Rule on every finding of review #${reviewId}.` });
  await post(ctx, w.id, `Three rounds on ${check} without agreement. The ${who} rules next.`, 'alert');
}

export async function submitReview(ctx: Ctx, workItem: number, check: string, verdict: 'pass' | 'block', findings: { where: string; why: string; fix: string }[]) {
  const w = await getItem(ctx, workItem);
  if (!ctx.role.owns_checks.includes(check)) refuse(`You don't own the ${check} check.`);
  if (verdict === 'block' && !findings.length) refuse('A block must list findings: where it is, why it is wrong, and what would fix it.');
  const clean = verdict === 'pass' ? [] : findings.map(({ where, why, fix }) => ({ where, why, fix }));
  const insert = async (sha: string) => (await ctx.sql.q<{ id: number }>(
    'insert into reviews (work_item, check_name, reviewer, verdict, findings, commit_sha) values ($1,$2,$3,$4,$5::jsonb,$6) returning id',
    [w.id, check, ctx.employee, verdict, JSON.stringify(clean), sha]))[0].id;

  if (w.stage === 'design' && check === 'design') {
    const id = await insert('design');
    if (verdict === 'pass') {
      await setStage(ctx, w.id, 'build');
      await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id });
      return 'Design approved. It goes to an engineer.';
    }
    if ((await blockCount(ctx, w.id, check)) >= 3) { await arbitrate(ctx, w, check, id); return 'Third block on this design: it goes to the CEO.'; }
    await enqueueFor(ctx, 'product-designer', { kind: 'redesign', priority: PRIORITY.fix, work_item: w.id, note: `Review #${id} blocked the design.` });
    return `Design sent back to the designer (review #${id}).`;
  }

  if (w.stage !== 'checks' || !w.pr) refuse(`#${w.id} has no change waiting for review (stage: ${w.stage}).`);
  const info = await ctx.gh.prInfo(w.pr!);
  if (info.state !== 'open') refuse(`PR #${w.pr} is ${info.state}.`);
  const id = await insert(info.headSha);
  if (verdict === 'block') {
    if ((await blockCount(ctx, w.id, check)) >= 3) await arbitrate(ctx, w, check, id);
    else if (w.owner) await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note: `Review #${id} (${check}) blocked the change.` });
  }
  await evaluate(ctx, w);
  return verdict === 'pass' ? `Passed ${check} on ${info.headSha.slice(0, 7)}.` : `Blocked ${check} (review #${id}). The builder has been told.`;
}

async function getReview(ctx: Ctx, id: number): Promise<Review> {
  const [r] = await ctx.sql.q<Review>('select * from reviews where id = $1', [id]);
  return r ?? refuse(`There is no review #${id}.`);
}

export async function contest(ctx: Ctx, reviewId: number, finding: number, argument: string) {
  const r = await getReview(ctx, reviewId);
  const w = await getItem(ctx, r.work_item);
  const builder = w.owner === ctx.employee || (w.stage === 'design' && is(ctx, 'product-designer'));
  if (!builder) refuse('Only the builder can contest a finding.');
  if (r.verdict !== 'block' || !r.findings[finding]) refuse(`Review #${r.id} has no finding ${finding + 1}.`);
  await post(ctx, w.id, `Contesting review #${r.id}, finding ${finding + 1}: ${argument}`, 'argument');
  await enqueueFor(ctx, 'devils-advocate', { kind: 'contest', priority: PRIORITY.fix, work_item: w.id, note: `Review #${r.id}, finding ${finding + 1}.` });
  return "Sent to the devil's advocate.";
}

export async function ruleOnFinding(ctx: Ctx, reviewId: number, finding: number, ruling: 'upheld' | 'narrowed' | 'refuted', note: string) {
  if (!is(ctx, 'devils-advocate', 'architect', 'ceo')) refuse("Only the devil's advocate, the architect or the CEO rule on findings.");
  const r = await getReview(ctx, reviewId);
  if (!r.findings[finding]) refuse(`Review #${r.id} has no finding ${finding + 1}.`);
  r.findings[finding] = { ...r.findings[finding], ruling, ruling_note: note };
  await ctx.sql.q('update reviews set findings = $2::jsonb where id = $1', [r.id, JSON.stringify(r.findings)]);
  const w = await getItem(ctx, r.work_item);
  await post(ctx, w.id, `Ruling on review #${r.id}, finding ${finding + 1}: ${ruling}. ${note}`, 'summary');
  await ctx.sql.q('insert into decisions (work_item, decided_by, what, why) values ($1,$2,$3,$4)',
    [w.id, ctx.employee, `${ruling} finding ${finding + 1} of review #${r.id}`, note]);
  const allRefuted = r.findings.every(f => f.ruling === 'refuted');
  if (w.stage === 'design' && r.commit_sha === 'design') {
    if (allRefuted) { await setStage(ctx, w.id, 'build'); await enqueueFor(ctx, 'engineer', { kind: 'build', priority: PRIORITY.work, work_item: w.id }); }
    else if (ruling !== 'refuted') await enqueueFor(ctx, 'product-designer', { kind: 'redesign', priority: PRIORITY.fix, work_item: w.id });
  } else if (w.stage === 'checks' && w.pr) {
    if (ruling !== 'refuted' && w.owner)
      await enqueueFor(ctx, roleIdOf(w.owner), { kind: 'fix', priority: PRIORITY.fix, work_item: w.id, employee: w.owner, note: `Finding ${finding + 1} of review #${r.id} was ${ruling}.` });
    await evaluate(ctx, w);
  }
  return 'Ruling recorded.';
}

export async function release(ctx: Ctx, workItem: number) {
  if (!is(ctx, 'release-manager')) refuse('Only the release manager releases.');
  return ctx.release(await getItem(ctx, workItem), ctx.employee);
}
```

- [ ] **Step 5: Write `release.ts`**

`company/harness/src/release.ts`:

```ts
import { readFile, lstat, realpath } from 'node:fs/promises';
import { join, sep } from 'node:path';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type ChecksConfig, owedChecks, checkStatus, allPassed, touchesLocked } from './checks.js';
import { Refusal } from './actions.js';
import { enqueue, PRIORITY } from './jobs.js';
import { roleIdOf } from './roles.js';
import type { Review, WorkItem } from './types.js';

export interface ReleaseDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; liveUrl: string;
  /** Applies the migrations of the PR head checked out at `dir`, a harness-owned clone. */
  applyMigrations: (dir: string) => Promise<void>;
  fetchFn?: typeof fetch; deployTimeoutMs?: number;
}

export const DESTRUCTIVE_SQL = /\b(drop\s+(table|schema|column)|truncate|delete\s+from\s+auth\.)/i;

/** A migration's text from the checkout of the PR head. Links, and paths that resolve outside the checkout, are refused. */
async function migrationText(root: string, rel: string): Promise<string> {
  const p = join(root, rel);
  const st = await lstat(p).catch(() => null);
  if (!st) return '';
  const [realRoot, real] = await Promise.all([realpath(root), realpath(p).catch(() => '')]);
  if (!st.isFile() || !real.startsWith(realRoot + sep)) throw new Refusal(`${rel} is not a regular file inside the change. Migrations must be plain files.`);
  return readFile(p, 'utf8');
}

export function makeRelease(d: ReleaseDeps) {
  const say = (w: WorkItem, by: string, kind: 'summary' | 'alert', body: string) =>
    d.sql.q('insert into messages (work_item, author, kind, body) values ($1,$2,$3,$4)', [w.id, by, kind, body]);

  async function liveOk(): Promise<boolean> {
    try {
      const res = await (d.fetchFn ?? fetch)(d.liveUrl, { redirect: 'follow' });
      return res.ok && /id="root"/.test(await res.text());
    } catch { return false; }
  }

  return async (w: WorkItem, by: string): Promise<string> => {
    if (w.stage !== 'checks' || !w.pr) throw new Refusal(`#${w.id} is not waiting for release (stage: ${w.stage}).`);
    const info = await d.gh.prInfo(w.pr);
    if (info.state !== 'open') throw new Refusal(`PR #${w.pr} is ${info.state}.`);
    const locked = touchesLocked(info.files);
    if (locked.length) throw new Refusal(`This change touches locked files (${locked.join(', ')}). It can never be released.`);
    const reviews = await d.sql.q<Review>('select * from reviews where work_item = $1', [w.id]);
    const st = checkStatus(owedChecks(info.files, d.cfg), reviews, info.headSha);
    if (!allPassed(st))
      throw new Refusal(`Not every check has passed: ${Object.entries(st).filter(([, v]) => v !== 'passed').map(([k, v]) => `${k} ${v}`).join(', ')}.`);
    if (!(await d.gh.ciGreen(info.headSha))) {
      await enqueue(d.sql, { role: 'release-manager', kind: 'release', priority: PRIORITY.release, work_item: w.id,
        not_before: new Date(Date.now() + 10 * 60_000), note: 'CI had not passed yet.' });
      return 'CI has not passed yet. A retry is queued for 10 minutes from now. End your shift.';
    }
    const migrations = [...new Set(info.files.map(f => f.path).filter(p => p.startsWith('supabase/migrations/')))];
    if (migrations.length) {
      const dir = await d.gh.checkoutPr(w.pr, info.headSha);
      for (const m of migrations)
        if (DESTRUCTIVE_SQL.test(await migrationText(dir, m))) throw new Refusal(`${m} removes data or structure. Migrations may only add.`);
      await d.applyMigrations(dir);
    }
    const mergeSha = await d.gh.merge(w.pr, info.headSha);
    const deploy = await d.gh.productionStatus(mergeSha, d.deployTimeoutMs ?? 15 * 60_000);
    const live = deploy === 'success' && (await liveOk());
    if (!live) {
      await d.gh.revert(mergeSha);
      await d.sql.q("update work_items set stage = 'build', updated_at = now() where id = $1", [w.id]);
      await say(w, by, 'alert', `Release of PR #${w.pr} failed (${deploy === 'success' ? 'the live site check failed' : `deploy ${deploy}`}). The change was reverted.`);
      if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'fix', priority: PRIORITY.fix, work_item: w.id,
        note: 'The release failed and was reverted. Find out why, fix it, and open the change again.' });
      return 'The release failed and was reverted. The builder has been told.';
    }
    await d.sql.q("update work_items set stage = 'released', updated_at = now() where id = $1", [w.id]);
    await say(w, by, 'summary', `Released PR #${w.pr} as ${mergeSha.slice(0, 7)}${migrations.length ? ` with ${migrations.length} migration(s)` : ''}. The live site is up.`);
    if (w.owner) await enqueue(d.sql, { role: roleIdOf(w.owner), employee: w.owner, kind: 'look-back', priority: PRIORITY.routine, work_item: w.id });
    return `Released #${w.id} (${mergeSha.slice(0, 7)}). The live site is up.`;
  };
}
```

- [ ] **Step 6: Run the tests and confirm they pass**

Run: `npx vitest run && npx tsc --noEmit`
Expected: every test passes, including 8 new action tests and 8 release tests.

- [ ] **Step 7: Commit**

```bash
git add company/harness/src/actions.ts company/harness/src/release.ts company/harness/test/actions-change.test.ts company/harness/test/release.test.ts
git commit -m "Company engine: changes, reviews, contests and release

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 12: Office tools and the shift briefing

**Files:**
- Create: `company/harness/src/office.ts`, `company/harness/src/briefing.ts`
- Test: `company/harness/test/office.test.ts`

**Interfaces:**
- Consumes: all actions; `tool` from the SDK; `Job`; `Role`.
- Produces:
  - `OfficeTool` (an SDK tool definition)
  - `officeTools(ctx: Ctx, h: { progress(): void; end(summary: string, next: string): void }): OfficeTool[]`, which gives each role only the tools it may use
  - `buildBriefing(sql, job: Job, role: Role, employee: string, handbook: string, now?: Date): Promise<{ system: string; prompt: string }>`

- [ ] **Step 1: Write the failing tests**

`company/harness/test/office.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES } from './helpers.js';
import { officeTools } from '../src/office.js';
import { buildBriefing } from '../src/briefing.js';
import { loadChecks } from '../src/checks.js';
import { getJob } from '../src/jobs.js';
import type { Ctx } from '../src/actions.js';

const ctxFor = async (employee: string): Promise<Ctx> => ({ sql: await freshNotebook(), gh: fakeGitHub(), cfg: await loadChecks(), roles: ALL_ROLES,
  employee, role: ALL_ROLES.get(employee.replace(/-\d+$/, ''))!, release: async () => 'released' });
const names = (ctx: Ctx) => officeTools(ctx, { progress() {}, end() {} }).map(t => t.name);

describe('office tools', () => {
  it('each role sees only its tools', async () => {
    const eng = names(await ctxFor('engineer-1'));
    expect(eng).toContain('open_change');
    expect(eng).not.toContain('decide');
    expect(eng).not.toContain('submit_review');
    expect(eng).not.toContain('release');
    expect(names(await ctxFor('code-reviewer'))).toContain('submit_review');
    expect(names(await ctxFor('ceo'))).toEqual(expect.arrayContaining(['decide', 'set_roadmap', 'rule_on_finding']));
    expect(names(await ctxFor('release-manager'))).toContain('release');
  });

  it('refusals come back as tool errors; work counts as progress; end_shift reports', async () => {
    const ctx = await ctxFor('ceo');
    let progress = 0; let ended = '';
    const tools = officeTools(ctx, { progress: () => { progress++; }, end: (s, n) => { ended = `${s} | ${n}`; } });
    const t = (n: string) => tools.find(x => x.name === n)!;
    const bad = await t('decide').handler({ work_item: 99, verdict: 'approve', reason: 'x' }, {});
    expect(bad).toMatchObject({ isError: true });
    expect(String((bad.content[0] as { text: string }).text)).toMatch(/no work item #99/);
    await t('set_status').handler({ text: 'Planning the week' }, {});
    expect(progress).toBe(0);
    await t('post').handler({ text: 'Weekly plan posted.' }, {});
    expect(progress).toBe(1);
    await t('end_shift').handler({ summary: 'Planned.', next_steps: 'None.' }, {});
    expect(ended).toBe('Planned. | None.');
  });
});

describe('briefing', () => {
  it('puts the handbook and role in the system prompt and the job in the first message', async () => {
    const ctx = await ctxFor('code-reviewer');
    await ctx.sql.q("insert into work_items (kind, title, body, stage, author, owner, branch, pr) values ('idea','Planner tweak','Fix the planner','checks','ceo','engineer-1','w/1-x',7)");
    await ctx.sql.q("insert into jobs (role, kind, priority, work_item) values ('code-reviewer','check:code-review',20,1)");
    await ctx.sql.q("insert into notebooks (employee, body) values ('code-reviewer','Watch for empty lists.')");
    const b = await buildBriefing(ctx.sql, await getJob(ctx.sql, 1), ctx.role, 'code-reviewer', '# HANDBOOK', new Date('2027-01-05T12:00:00Z'));
    expect(b.system).toMatch(/^# HANDBOOK/);
    expect(b.system).toMatch(/You are the code-reviewer\./);
    expect(b.prompt).toMatch(/Job #1: check:code-review/);
    expect(b.prompt).toMatch(/code-review check only/);
    expect(b.prompt).toMatch(/#1 Planner tweak/);
    expect(b.prompt).toMatch(/Watch for empty lists\./);
    expect(b.prompt).toMatch(/2027-01-05/);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/office.test.ts`
Expected: FAIL, because the modules are missing.

- [ ] **Step 3: Write `office.ts`**

`company/harness/src/office.ts`:

```ts
import { tool, type SdkMcpToolDefinition } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import * as A from './actions.js';
import type { Role } from './roles.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OfficeTool = SdkMcpToolDefinition<any>;
type Hooks = { progress(): void; end(summary: string, next: string): void };

const EVERYONE = '*';
const WHO: Record<string, string[] | typeof EVERYONE> = {
  set_status: EVERYONE, post: EVERYONE, read_thread: EVERYONE, board: EVERYONE, get_item: EVERYONE,
  file_idea: EVERYONE, file_bug: EVERYONE, argue: EVERYONE, write_notebook: EVERYONE, end_shift: EVERYONE,
  decide: ['ceo', 'product-manager'],
  write_plan: ['product-manager', 'architect'],
  write_design: ['product-designer'],
  open_change: ['engineer', 'hr-lead', 'chief-of-staff'],
  contest: ['engineer', 'hr-lead', 'chief-of-staff', 'product-designer'],
  rule_on_finding: ['devils-advocate', 'architect', 'ceo'],
  release: ['release-manager'],
  set_roadmap: ['ceo'],
};
const NOT_PROGRESS = new Set(['set_status', 'read_thread', 'board', 'get_item', 'end_shift']);

function allowed(name: string, role: Role) {
  if (name === 'submit_review') return role.owns_checks.length > 0;
  const w = WHO[name];
  return w === EVERYONE || (w ?? []).includes(role.id);
}

export function officeTools(ctx: A.Ctx, h: Hooks): OfficeTool[] {
  const run = async (name: string, fn: () => Promise<string>) => {
    try {
      const text = await fn();
      if (!NOT_PROGRESS.has(name)) h.progress();
      return { content: [{ type: 'text' as const, text }] };
    } catch (e) {
      if (e instanceof A.Refusal) return { content: [{ type: 'text' as const, text: `Refused: ${e.message}` }], isError: true };
      throw e;
    }
  };
  const item = z.number().int().positive().describe('Work item number, e.g. 12 for #12');
  const size = z.enum(['small', 'medium', 'large']);

  const all: OfficeTool[] = [
    tool('set_status', "Set the one line the owner's dashboard shows as what you are doing right now. Update it whenever you start something new.",
      { text: z.string().min(1).max(140) }, a => run('set_status', () => A.setStatus(ctx, a.text))),
    tool('post', 'Post a message on a work item thread. Leave out work_item to post company-wide.',
      { work_item: item.optional(), text: z.string().min(1) }, a => run('post', () => A.post(ctx, a.work_item ?? null, a.text))),
    tool('read_thread', 'Read the latest 40 messages on a work item.', { work_item: item }, a => run('read_thread', () => A.readThread(ctx, a.work_item))),
    tool('board', 'List every open work item with its stage and owner.', {}, () => run('board', () => A.board(ctx))),
    tool('get_item', 'Read a work item in full: pitch, plans, design, branch, PR and the latest review for each check.',
      { work_item: item }, a => run('get_item', () => A.describeItem(ctx, a.work_item))),
    tool('file_idea', 'Pitch an idea. It opens a debate. Give real evidence.',
      { title: z.string().min(3).max(120), problem: z.string(), who: z.string(), evidence: z.string(), size, touches_data: z.boolean().describe('True if it touches personal data, email, privacy or the public website') },
      a => run('file_idea', () => A.fileIdea(ctx, a))),
    tool('file_bug', 'Report a bug. The product manager triages it.', { title: z.string().min(3).max(120), details: z.string() },
      a => run('file_bug', () => A.fileBug(ctx, a))),
    tool('argue', 'Add your position to a pitch being debated. At most twice per pitch.', { work_item: item, position: z.string().min(1) },
      a => run('argue', () => A.argue(ctx, a.work_item, a.position))),
    tool('decide', 'Approve, reject or park a pitch (CEO) or a bug (product manager), with a reason.',
      { work_item: item, verdict: z.enum(['approve', 'reject', 'park']), reason: z.string().min(1) },
      a => run('decide', () => A.decide(ctx, a.work_item, a.verdict, a.reason))),
    tool('write_plan', 'Write the product plan (product manager: include size and needs_design) or the technical plan (architect).',
      { work_item: item, part: z.enum(['product', 'technical']), plan: z.string().min(1), size: size.optional(), needs_design: z.boolean().optional() },
      a => run('write_plan', () => A.writePlan(ctx, a.work_item, a.part === 'product'
        ? { part: 'product', plan: a.plan, size: a.size ?? A.refuse('A product plan needs a size.'), needs_design: a.needs_design ?? false }
        : { part: 'technical', plan: a.plan }))),
    tool('write_design', 'Save the design for a work item in design.', { work_item: item, design: z.string().min(1) },
      a => run('write_design', () => A.writeDesign(ctx, a.work_item, a.design))),
    tool('open_change', 'Publish your committed branch and open or update its pull request. The engine works out which checks it owes.',
      { work_item: item.optional().describe('Leave out only for a change with no work item yet'), title: z.string().min(3).max(100), summary: z.string().min(1) },
      a => run('open_change', () => A.openChange(ctx, a))),
    tool('submit_review', 'Submit your check: pass, or block with findings (where, why, fix).',
      { work_item: item, check: z.string(), verdict: z.enum(['pass', 'block']),
        findings: z.array(z.object({ where: z.string(), why: z.string(), fix: z.string() })).default([]) },
      a => run('submit_review', () => A.submitReview(ctx, a.work_item, a.check, a.verdict, a.findings))),
    tool('contest', "Ask the devil's advocate to test a blocking finding you believe is wrong.",
      { review: z.number().int().positive(), finding: z.number().int().min(1), argument: z.string().min(1) },
      a => run('contest', () => A.contest(ctx, a.review, a.finding - 1, a.argument))),
    tool('rule_on_finding', 'Rule on a finding: upheld, narrowed or refuted, with a reason. A refuted finding stops blocking.',
      { review: z.number().int().positive(), finding: z.number().int().min(1), ruling: z.enum(['upheld', 'narrowed', 'refuted']), note: z.string().min(1) },
      a => run('rule_on_finding', () => A.ruleOnFinding(ctx, a.review, a.finding - 1, a.ruling, a.note))),
    tool('release', 'Release a change whose checks have all passed: migrations, merge, live check, revert if broken.',
      { work_item: item }, a => run('release', () => A.release(ctx, a.work_item))),
    tool('set_roadmap', "Replace the company's roadmap.", { text: z.string().min(1) }, a => run('set_roadmap', () => A.setRoadmap(ctx, a.text))),
    tool('write_notebook', 'Replace your private notebook: short notes your next shift needs. Under 2,000 words.',
      { text: z.string() }, a => run('write_notebook', () => A.writeNotebook(ctx, a.text))),
    tool('end_shift', 'End your shift. Call it last, once, with what you did and what should happen next.',
      { summary: z.string().min(1), next_steps: z.string().min(1) },
      async a => { h.end(a.summary, a.next_steps); return { content: [{ type: 'text' as const, text: 'Shift over. Stop now.' }] }; }),
  ];
  return all.filter(t => allowed(t.name, ctx.role));
}
```

- [ ] **Step 4: Write `briefing.ts`**

`company/harness/src/briefing.ts`:

```ts
import type { Sql } from './db.js';
import type { Job } from './types.js';
import type { Role } from './roles.js';
import { itemText, threadText, boardText } from './actions.js';

const SHIFT_RULES = (employee: string) => `
# How your shift works
- You are ${employee}. This shift has one job, described in the first message. Do that job well, then call end_shift.
- Never ask the owner anything and never wait for him. Decide by the handbook, and write down why.
- Anything other employees need to know goes through the office tools (post, file_idea, file_bug, submit_review and the rest). Nobody reads your chat text.
- Call set_status with one short line whenever you start something new. The owner watches it.
- Read only what the job needs. Don't explore the whole repository.
- If you are blocked, post why on the work item and end the shift. Don't guess.
- You can't push, merge, deploy or touch the live database. The office tools do those things when the rules allow.`;

const HINTS: [RegExp, (j: Job) => string][] = [
  [/^debate$/, () => 'Read the pitch and the thread, then call argue once with your view from your role.'],
  [/^rebuttal$/, () => "Answer the devil's advocate with argue, once."],
  [/^triage$/, () => 'Decide this bug with decide (approve, reject or park) and a reason. If you approve it, write its plan in the same shift.'],
  [/^plan$/, () => 'Write the product plan with write_plan (part "product"): what done means as checkable statements, what is out of scope, who it affects, the size, and whether it needs design.'],
  [/^tech-plan$/, () => 'Write the technical plan with write_plan (part "technical"): how to build it, database changes, risks, and how to split it into small changes.'],
  [/^(re)?design$/, () => 'Write or revise the design with write_design. Follow the existing look of Quad.'],
  [/^build$/, () => 'Build it on the branch that is already checked out. Commit in small steps with tests, then call open_change with the work item number.'],
  [/^fix$/, () => 'Read the blocking review with get_item, fix the code, commit, then call open_change again with the same work item. Contest a finding only if it is wrong.'],
  [/^check:(.+)$/, j => `Review this work for the ${j.kind.slice(6)} check only, then call submit_review. ${j.kind === 'check:design' && j.note ? j.note : 'The pull request branch is checked out.'}`],
  [/^contest$/, () => 'Test the contested finding against the code. Rule on it with rule_on_finding.'],
  [/^arbitrate$/, () => 'Three rounds have passed. Rule on every blocking finding with rule_on_finding.'],
  [/^release$/, () => 'Call release for this work item. If it refuses or fails, post what happened.'],
  [/^look-back$/, () => "Post three lines on the work item: what went well, what didn't, what to change."],
  [/^routine:(.+)$/, j => `Do your ${j.kind.slice(8)} routine as your job description says.`],
];

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '\n…(trimmed)' : s);

export async function buildBriefing(sql: Sql, job: Job, role: Role, employee: string, handbook: string, now = new Date()) {
  const system = `${handbook.trim()}\n\n---\n# Your job: ${role.title} (${employee})\n${role.prompt}\n${SHIFT_RULES(employee)}`;
  const hint = HINTS.find(([re]) => re.test(job.kind))?.[1](job) ?? 'Do the job described in the note.';
  const [nb] = await sql.q<{ body: string }>('select body from notebooks where employee = $1', [employee]);
  const [last] = await sql.q<{ summary: string | null; outcome: string | null; ended_at: Date | null }>(
    'select summary, outcome, ended_at from shifts where employee = $1 and ended_at is not null order by id desc limit 1', [employee]);
  const wide = job.work_item == null || job.kind.startsWith('routine:');
  const [roadmap] = await sql.q<{ body: string }>('select body from roadmap where id = 1');
  const parts = [
    `You are ${employee} (${role.title}). Today is ${now.toISOString().slice(0, 10)} (UTC).`,
    `# This shift's job\nJob #${job.id}: ${job.kind}${job.note ? `. Note: ${job.note}` : ''}\n${hint}`,
    job.work_item != null ? `# Work item\n${clip(await itemText(sql, job.work_item), 12_000)}` : '',
    job.work_item != null ? `# Thread\n${clip(await threadText(sql, job.work_item), 8_000)}` : '',
    `# Your notebook\n${nb?.body || '(empty)'}`,
    last ? `# Your last shift (${last.outcome}, ${last.ended_at?.toISOString().slice(0, 16)})\n${last.summary ?? '(no summary)'}` : '',
    wide ? `# Company board\n${clip(await boardText(sql), 6_000)}` : '',
    wide && roadmap?.body ? `# Roadmap\n${clip(roadmap.body, 4_000)}` : '',
  ];
  return { system, prompt: parts.filter(Boolean).join('\n\n') };
}
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npx vitest run test/office.test.ts && npx tsc --noEmit`
Expected: PASS (3 tests).

- [ ] **Step 6: Commit**

```bash
git add company/harness/src/office.ts company/harness/src/briefing.ts company/harness/test/office.test.ts
git commit -m "Company engine: office tools and shift briefing

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 13: Shift runner

**Files:**
- Create: `company/harness/src/shift.ts`
- Modify: `company/harness/test/helpers.ts` (add the fake SDK message builders)
- Test: `company/harness/test/shift.test.ts`

**Interfaces:**
- Consumes: `getJob`, `enqueue`, `readGate`, `getSettings`, `recordRateLimit`, `totalTokens`, `guardHooks`, `EventSink`, `eventsFrom`, `officeTools`, `buildBriefing`, `employeeIds`, `modelId`, `roleIdOf`, `claudeSpawn`, `SpawnFn`.
- Produces:
  - `ShiftDeps = { sql; gh; cfg; roles; workDir: string; handbook: string; secrets: { oauthToken?: string; apiKey?: string; codeMode?: string }; release; isolateAs?: string; claudeBin?: string; spawnFn?: SpawnFn; run?: (prompt, options, tools) => AsyncIterable<SDKMessage>; limits?: { stallMs?: number; hardStopMs?: number; tickMs?: number }; now?: () => Date }`
    - `workDir` is the employee's own clone: its `cwd` and the root its guards protect. The harness loads roles, checks and the handbook from its own checkout (Task 15), never from here.
    - `isolateAs` set: the employee's claude starts through `spawnClaudeCodeProcess` as that Unix user, via `sudo`, with only Claude's variables. Unset (the Mac, tests): it spawns normally.
    - `claudeBin` becomes `pathToClaudeCodeExecutable`: a claude binary the worker can run. `spawnFn` is a test seam.
  - `Outcome = 'done' | 'max_turns' | 'budget' | 'stalled' | 'timeout' | 'error' | 'rate_limited' | 'auth' | 'gated' | 'no_role'`
  - `runShift(d: ShiftDeps, jobId: number): Promise<Outcome>`
  - `BOUND_KINDS = ['fix', 'rebuttal', 'look-back']`: jobs of these kinds stay with the same employee when they are re-queued

- [ ] **Step 1: Add the message builders to `test/helpers.ts`**

Append:

```ts
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import type { OfficeTool } from '../src/office.js';

export const msg = {
  say: (text: string, tokens = 100, error?: string): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, uuid: 'u', session_id: 's', ...(error ? { error } : {}),
    message: { content: [{ type: 'text', text }], usage: { input_tokens: tokens, output_tokens: 0, cache_creation_input_tokens: 0 } } }) as never,
  tool: (name: string, input: unknown): SDKMessage => ({ type: 'assistant', parent_tool_use_id: null, uuid: 'u', session_id: 's',
    message: { content: [{ type: 'tool_use', id: 't', name, input }], usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0 } } }) as never,
  result: (subtype = 'success'): SDKMessage => ({ type: 'result', subtype, num_turns: 3, total_cost_usd: 0.01, result: 'Finished.',
    modelUsage: { sonnet: { inputTokens: 100, outputTokens: 20, cacheReadInputTokens: 500, cacheCreationInputTokens: 30 } } }) as never,
  limit: (status: string, utilization: number, resetsAt: number): SDKMessage => ({ type: 'rate_limit_event', uuid: 'u', session_id: 's',
    rate_limit_info: { status, rateLimitType: 'five_hour', utilization, resetsAt } }) as never,
};

/** A fake employee: call office tools by name, yield messages, honour aborts. */
export const callTool = (tools: OfficeTool[], name: string, args: unknown) => tools.find(t => t.name === name)!.handler(args as never, {});
```

- [ ] **Step 2: Write the failing tests**

`company/harness/test/shift.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, msg, callTool } from './helpers.js';
import { runShift, type ShiftDeps } from '../src/shift.js';
import { loadChecks } from '../src/checks.js';
import type { SpawnFn } from '../src/isolate.js';
import type { Sql } from '../src/db.js';

let sql: Sql;
let gh: ReturnType<typeof fakeGitHub>;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const deps = async (run: ShiftDeps['run'], extra: Partial<ShiftDeps> = {}): Promise<ShiftDeps> => ({
  sql, gh, cfg: await loadChecks(), roles: ALL_ROLES, workDir: '/srv/work', handbook: '# H', secrets: { oauthToken: 'tok' },
  release: async () => 'released', run, ...extra });
const job = async () => (await sql.q<{ state: string; attempts: number; employee: string | null; note: string }>('select state, attempts, employee, note from jobs where id = 1'))[0];
const shift = async () => (await sql.q<{ outcome: string; total_tokens: string; turns: number; summary: string }>('select outcome, total_tokens, turns, summary from shifts'))[0];

beforeEach(async () => {
  sql = await freshNotebook();
  gh = fakeGitHub();
  await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('hello','routine:manual',60,'running','hello', now())");
});

describe('runShift', () => {
  it('runs the employee, records events and tokens, and finishes the job', async () => {
    let sawOptions: Record<string, unknown> = {};
    const out = await runShift(await deps(async function* (_p, o, tools) {
      sawOptions = o as never;
      yield msg.tool('mcp__office__set_status', { text: 'Saying hello' });
      await callTool(tools, 'set_status', { text: 'Saying hello' });
      await callTool(tools, 'post', { text: 'Hello from the engine test.' });
      await callTool(tools, 'end_shift', { summary: 'Said hello.', next_steps: 'None.' });
      yield msg.result();
    }), 1);
    expect(out).toBe('done');
    expect(await job()).toMatchObject({ state: 'done', attempts: 1 });
    expect(await shift()).toMatchObject({ outcome: 'done', total_tokens: '150', turns: 3, summary: expect.stringMatching(/^Said hello\./) });
    const [m] = await sql.q<{ body: string }>('select body from messages');
    expect(m.body).toBe('Hello from the engine test.');
    const [e] = await sql.q<{ state: string }>("select state from employees where id = 'hello'");
    expect(e.state).toBe('off');
    expect(await sql.q("select 1 from events where tool = 'office.set_status'")).toHaveLength(1);
    expect(sawOptions).toMatchObject({ model: 'sonnet', permissionMode: 'bypassPermissions', maxTurns: 30, cwd: '/srv/work' });
    expect(sawOptions.spawnClaudeCodeProcess).toBeUndefined();
    expect((sawOptions.env as Record<string, string>).CLAUDE_CODE_OAUTH_TOKEN).toBe('tok');
    expect((sawOptions.env as Record<string, string>).NOTEBOOK_URL).toBeUndefined();
    expect(gh.calls).toContain('dispatch dispatch.yml');
  });

  it('runs an isolated employee as the worker user through sudo, with only Claude settings', async () => {
    const spawned: { command: string; args: string[]; env: Record<string, string>; cwd?: string }[] = [];
    const spawnFn: SpawnFn = (command, args, o) => { spawned.push({ command, args, env: o.env, cwd: o.cwd }); return {} as never; };
    let sawOptions: Record<string, unknown> = {};
    await runShift(await deps(async function* (_p, o) {
      sawOptions = o as never;
      // What the SDK hands its spawner: the env from options, plus its own flags. The secrets are planted to prove they are dropped.
      o.spawnClaudeCodeProcess!({ command: '/usr/local/bin/claude-company', args: ['--output-format', 'stream-json'], cwd: o.cwd,
        signal: new AbortController().signal,
        env: { ...o.env, CLAUDE_CODE_ENTRYPOINT: 'sdk-ts', GH_APP_PRIVATE_KEY: 'KEY-VALUE', NOTEBOOK_URL: 'NOTEBOOK-VALUE', QUAD_DB_URL: 'QUADDB-VALUE' } });
      yield msg.result();
    }, { isolateAs: 'worker', claudeBin: '/usr/local/bin/claude-company', spawnFn, secrets: { oauthToken: 'OAUTH-VALUE' } }), 1);
    expect(sawOptions).toMatchObject({ cwd: '/srv/work', pathToClaudeCodeExecutable: '/usr/local/bin/claude-company' });
    expect(spawned).toHaveLength(1);
    const [s] = spawned;
    expect(s.command).toBe('/usr/bin/sudo');
    expect(s.cwd).toBe('/srv/work');
    expect(s.args.slice(0, 4)).toEqual(['-n', '-u', 'worker', '-H']);
    expect(s.args).toContain('HOME=/home/worker');
    expect(s.args.slice(-3)).toEqual(['/usr/local/bin/claude-company', '--output-format', 'stream-json']);
    expect(Object.keys(s.env).sort()).toEqual(['CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_EXPERIMENTAL_CODE_MODE', 'CLAUDE_CODE_OAUTH_TOKEN',
      'CLAUDE_CODE_SUBPROCESS_ENV_SCRUB', 'DISABLE_AUTOUPDATER']);
    expect(s.env.CLAUDE_CODE_OAUTH_TOKEN).toBe('OAUTH-VALUE');
    expect(s.args.join(' ')).not.toContain('OAUTH-VALUE');
    const all = JSON.stringify(s);
    for (const bad of ['GH_APP_PRIVATE_KEY', 'NOTEBOOK_URL', 'QUAD_DB_URL', 'KEY-VALUE', 'NOTEBOOK-VALUE', 'QUADDB-VALUE']) expect(all).not.toContain(bad);
  });

  it('stops at the token budget and re-queues once', async () => {
    const out = await runShift(await deps(async function* () { yield msg.say('reading', 200_000); yield msg.say('more', 10); }), 1);
    expect(out).toBe('budget');
    expect(await job()).toMatchObject({ state: 'queued', attempts: 1, employee: null });
    expect((await job()).note).toMatch(/budget/);
  });

  it('fails the job after a second bad shift and alerts the company', async () => {
    await sql.q('update jobs set attempts = 1 where id = 1');
    await runShift(await deps(async function* () { yield msg.say('reading', 200_000); }), 1);
    expect((await job()).state).toBe('failed');
    expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
  });

  it('waits without starting while the company is paused', async () => {
    await sql.q('update settings set paused = true');
    expect(await runShift(await deps(async function* () { throw new Error('must not run'); }), 1)).toBe('gated');
    expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
    expect(await sql.q('select 1 from shifts')).toHaveLength(0);
  });

  it('pauses on a rejected rate limit and retries after the reset', async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    expect(await runShift(await deps(async function* () { yield msg.limit('rejected', 1, reset); yield msg.say('x'); }), 1)).toBe('rate_limited');
    const [j] = await sql.q<{ state: string; attempts: number; later: boolean }>("select state, attempts, not_before > now() + interval '50 minutes' as later from jobs");
    expect(j).toEqual({ state: 'queued', attempts: 0, later: true });
    expect(await sql.q("select 1 from usage where status = 'rejected'")).toHaveLength(1);
  });

  it('switches the company to API credits when the subscription token fails', async () => {
    expect(await runShift(await deps(async function* () { yield msg.say('', 1, 'authentication_failed'); }), 1)).toBe('auth');
    const [s] = await sql.q<{ auth_mode: string; later: boolean }>("select auth_mode, auth_retry_at > now() as later from settings");
    expect(s).toEqual({ auth_mode: 'credits', later: true });
    expect(await job()).toMatchObject({ state: 'queued', attempts: 0 });
  });

  it('ends a shift that stops making progress', async () => {
    const out = await runShift(await deps(async function* (_p, o) {
      yield msg.say('thinking');
      for (let i = 0; i < 50; i++) { await sleep(20); if (o.abortController?.signal.aborted) throw new Error('aborted'); yield msg.say('still thinking', 1); }
    }, { limits: { stallMs: 100, tickMs: 10 } }), 1);
    expect(out).toBe('stalled');
  });

  it('checks out the item branch, or creates one for a new build', async () => {
    await sql.q("insert into work_items (kind, title, stage, author) values ('idea','Deadline reminders!','build','ceo')");
    await sql.q("update jobs set role = 'engineer', kind = 'build', work_item = 1, employee = 'engineer-1' where id = 1");
    await runShift(await deps(async function* () { yield msg.result(); }), 1);
    expect(gh.calls[0]).toBe('checkout w/1-deadline-reminders new');
    const [w] = await sql.q<{ branch: string; owner: string }>('select branch, owner from work_items');
    expect(w).toEqual({ branch: 'w/1-deadline-reminders', owner: 'engineer-1' });
  });
});
```

- [ ] **Step 3: Run them and confirm they fail**

Run: `npx vitest run test/shift.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 4: Write `shift.ts`**

`company/harness/src/shift.ts`:

```ts
import { query, createSdkMcpServer, type Options, type SDKMessage, type ModelUsage } from '@anthropic-ai/claude-agent-sdk';
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import type { ChecksConfig } from './checks.js';
import { type Role, employeeIds, modelId } from './roles.js';
import type { Job, WorkItem } from './types.js';
import { getJob } from './jobs.js';
import { readGate, getSettings, recordRateLimit, totalTokens } from './governor.js';
import { guardHooks } from './guards.js';
import { EventSink, eventsFrom } from './events.js';
import { officeTools, type OfficeTool } from './office.js';
import { buildBriefing } from './briefing.js';
import { claudeSpawn, type SpawnFn } from './isolate.js';
import type { Ctx } from './actions.js';

export interface ShiftDeps {
  sql: Sql; gh: GitHubPort; cfg: ChecksConfig; roles: Map<string, Role>; handbook: string;
  /** The employee's own clone: its cwd and the root its guards protect. Never the harness checkout. */
  workDir: string;
  secrets: { oauthToken?: string; apiKey?: string; codeMode?: string };
  release: (w: WorkItem, by: string) => Promise<string>;
  /** Run the employee's claude as this Unix user, through sudo. Unset (the Mac, tests): spawn normally. */
  isolateAs?: string;
  /** A claude binary the worker can execute. Unset: the SDK's bundled one. */
  claudeBin?: string;
  /** Test seam for the isolated spawn. */
  spawnFn?: SpawnFn;
  run?: (prompt: string, options: Options, tools: OfficeTool[]) => AsyncIterable<SDKMessage>;
  limits?: { stallMs?: number; hardStopMs?: number; tickMs?: number };
  now?: () => Date;
}

export type Outcome = 'done' | 'max_turns' | 'budget' | 'stalled' | 'timeout' | 'error' | 'rate_limited' | 'auth' | 'gated' | 'no_role';
export const BOUND_KINDS = ['fix', 'rebuttal', 'look-back'];

const slug = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'work';
const AUTH_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'billing_error', 'account_on_hold']);

/** Put a job back in the queue. undoAttempt=true when the shift's failure wasn't the job's fault (limits, auth). */
async function requeue(sql: Sql, job: Job, notBefore: Date, note: string, undoAttempt: boolean) {
  await sql.q(
    `update jobs set state = 'queued', not_before = $2, note = $3, started_at = null,
       employee = $4, attempts = attempts - $5 where id = $1`,
    [job.id, notBefore, note, BOUND_KINDS.includes(job.kind) ? job.employee : null, undoAttempt ? 1 : 0]);
}

export async function runShift(d: ShiftDeps, jobId: number): Promise<Outcome> {
  const now = d.now ?? (() => new Date());
  const job = await getJob(d.sql, jobId);
  const role = d.roles.get(job.role);
  if (!role) {
    await d.sql.q("update jobs set state = 'failed', note = $2 where id = $1", [job.id, `No role file for ${job.role}.`]);
    return 'no_role';
  }
  const employee = job.employee ?? employeeIds(role)[0];

  const gate = await readGate(d.sql, now());
  if (!gate.open || (role.model === 'fable' && !gate.fableOpen)) {
    await requeue(d.sql, job, gate.retryAt ?? new Date(now().getTime() + 30 * 60_000), `Waited: ${gate.reason}.`, false);
    await d.sql.q("update employees set state = 'off' where id = $1", [employee]);
    return 'gated';
  }

  const settings = await getSettings(d.sql);
  const credits = role.billing === 'credits' || (settings.auth_mode === 'credits' && !!settings.auth_retry_at && settings.auth_retry_at > now());
  const billing = credits ? 'credits' : 'subscription';
  const authEnv: Record<string, string> = {};
  if (credits && d.secrets.apiKey) authEnv.ANTHROPIC_API_KEY = d.secrets.apiKey;
  if (!credits && d.secrets.oauthToken) authEnv.CLAUDE_CODE_OAUTH_TOKEN = d.secrets.oauthToken;

  const [{ id: shiftId }] = await d.sql.q<{ id: number }>(
    'insert into shifts (job, employee, model, billing) values ($1,$2,$3,$4) returning id', [job.id, employee, role.model, billing]);
  await d.sql.q('update jobs set attempts = attempts + 1, employee = $2 where id = $1', [job.id, employee]);
  await d.sql.q(
    `insert into employees (id, role, state, work_item, status_line, shift_started) values ($1,$2,'working',$3,'Starting',now())
     on conflict (id) do update set state = 'working', work_item = excluded.work_item, status_line = 'Starting', shift_started = now()`,
    [employee, role.id, job.work_item]);

  const sink = new EventSink(d.sql, shiftId, employee);
  let outcome = 'error' as Outcome; // `as`: stop() changes it inside callbacks, so don't let TypeScript narrow it
  let ended: { summary: string; next: string } | null = null;
  let resultText = '';
  let lastProgress = Date.now();
  let liveTokens = 0, turns = 0, cost = 0;
  let modelUsage: Record<string, ModelUsage> = {};
  let resetAt: Date | null = null;
  const abort = new AbortController();
  const stop = (o: Outcome) => { if (!abort.signal.aborted) { outcome = o; abort.abort(); } };
  const lim = { stallMs: 15 * 60_000, hardStopMs: 5 * 3600_000, tickMs: 30_000, ...d.limits };
  const started = Date.now();
  const timer = setInterval(() => {
    if (Date.now() - lastProgress > lim.stallMs) stop('stalled');
    else if (Date.now() - started > lim.hardStopMs) stop('timeout');
  }, lim.tickMs);

  try {
    if (job.work_item != null) {
      const [w] = await d.sql.q<WorkItem>('select * from work_items where id = $1', [job.work_item]);
      if (w?.branch) await d.gh.checkout(w.branch, false);
      else if (w && job.kind === 'build') {
        const branch = `w/${w.id}-${slug(w.title)}`;
        await d.gh.checkout(branch, true);
        await d.sql.q('update work_items set branch = $2, owner = $3, updated_at = now() where id = $1', [w.id, branch, employee]);
      }
    }
    const ctx: Ctx = { sql: d.sql, gh: d.gh, cfg: d.cfg, roles: d.roles, employee, role, release: d.release };
    const tools = officeTools(ctx, { progress: () => { lastProgress = Date.now(); }, end: (summary, next) => { ended = { summary, next }; } });
    const brief = await buildBriefing(d.sql, job, role, employee, d.handbook, now());
    const options: Options = {
      model: modelId(role.model),
      cwd: d.workDir,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: brief.system },
      settingSources: ['project'],
      permissionMode: 'bypassPermissions',
      allowDangerouslySkipPermissions: true,
      hooks: guardHooks(d.workDir, (tool, reason) => sink.push({ kind: 'deny', tool, text: reason })),
      mcpServers: { office: createSdkMcpServer({ name: 'office', version: '1.0.0', tools }) },
      disallowedTools: ['Agent', 'Task', 'WebSearch', 'WebFetch'],
      maxTurns: role.max_turns,
      abortController: abort,
      persistSession: false,
      env: {
        PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', LANG: 'C.UTF-8', CI: '1',
        CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1', CLAUDE_CODE_EXPERIMENTAL_CODE_MODE: d.secrets.codeMode ?? '0', DISABLE_AUTOUPDATER: '1',
        ...authEnv,
      },
      ...(d.claudeBin ? { pathToClaudeCodeExecutable: d.claudeBin } : {}),
      // Isolated: the claude process runs as another Unix user, so it can't read the harness's /proc/<pid>/environ.
      ...(d.isolateAs ? { spawnClaudeCodeProcess: claudeSpawn(d.isolateAs, d.spawnFn) } : {}),
    };
    const run = d.run ?? ((prompt: string, o: Options) => query({ prompt, options: o }));
    try {
      for await (const m of run(brief.prompt, options, tools)) {
        sink.push(...eventsFrom(m));
        if (m.type === 'assistant') {
          const u = m.message.usage as { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number } | undefined;
          liveTokens += (u?.input_tokens ?? 0) + (u?.output_tokens ?? 0) + (u?.cache_creation_input_tokens ?? 0);
          if (m.error && AUTH_ERRORS.has(m.error)) stop('auth');
          for (const b of m.message.content as Array<{ type: string; name?: string; input?: { command?: string } }>)
            if (b.type === 'tool_use' && b.name === 'Bash' && /\bgit\s+commit\b/.test(b.input?.command ?? '')) lastProgress = Date.now();
          if (liveTokens > role.shift_token_budget) stop('budget');
        }
        if (m.type === 'rate_limit_event') {
          await recordRateLimit(d.sql, m.rate_limit_info);
          if (m.rate_limit_info.status === 'rejected') {
            const r = m.rate_limit_info.resetsAt;
            resetAt = r == null ? null : new Date(r > 1e12 ? r : r * 1000);
            stop('rate_limited');
          }
        }
        if (m.type === 'result') {
          turns = m.num_turns; cost = m.total_cost_usd; modelUsage = m.modelUsage;
          if ('result' in m) resultText = String(m.result ?? '');
          if (!abort.signal.aborted) outcome = m.subtype === 'error_max_turns' ? 'max_turns' : m.subtype === 'success' ? 'done' : 'error';
        }
        if (ended && !abort.signal.aborted) { outcome = 'done'; abort.abort(); }
        if (abort.signal.aborted) break;
      }
    } catch (e) {
      if (!abort.signal.aborted) sink.push({ kind: 'end', text: `error: ${String(e).slice(0, 200)}` });
    }
  } catch (e) {
    sink.push({ kind: 'end', text: `setup error: ${String(e).slice(0, 200)}` });
    outcome = 'error';
  } finally {
    clearInterval(timer);
  }

  await sink.close();
  const endedNow = ended as { summary: string; next: string } | null;
  const summary = endedNow ? endedNow.summary : resultText.slice(0, 1000) || null;
  const total = Object.keys(modelUsage).length ? totalTokens(modelUsage) : liveTokens;
  await d.sql.q(
    `update shifts set ended_at = now(), outcome = $2, turns = $3, tokens = $4::jsonb, total_tokens = $5, cost_usd = $6, summary = $7 where id = $1`,
    [shiftId, outcome, turns, JSON.stringify(modelUsage), total, cost, endedNow ? `${endedNow.summary}\nNext: ${endedNow.next}` : summary]);
  await d.sql.q("update employees set state = 'off', status_line = '', work_item = null, shift_started = null where id = $1", [employee]);

  const fresh = await getJob(d.sql, job.id);
  if (outcome === 'done') {
    await d.sql.q("update jobs set state = 'done' where id = $1", [job.id]);
    if (billing === 'subscription' && settings.auth_mode === 'credits')
      await d.sql.q("update settings set auth_mode = 'subscription', auth_retry_at = null where id = 1");
  } else if (outcome === 'rate_limited') {
    await requeue(d.sql, fresh, resetAt ?? new Date(Date.now() + 60 * 60_000), 'Paused by the usage limit.', true);
  } else if (outcome === 'auth') {
    if (billing === 'subscription') {
      await d.sql.q("update settings set auth_mode = 'credits', auth_retry_at = now() + interval '24 hours' where id = 1");
      await requeue(d.sql, fresh, new Date(), 'The subscription token was refused; retrying on API credits.', true);
    } else {
      await requeue(d.sql, fresh, new Date(Date.now() + 6 * 3600_000), 'Both the subscription and the API credits were refused.', true);
      await d.sql.q("insert into messages (author, kind, body) values ('engine','alert','Both the subscription token and the API credits were refused. The company is waiting.')");
    }
  } else if (fresh.attempts < 2) {
    await requeue(d.sql, fresh, new Date(), `Previous shift ended: ${outcome}. ${summary ?? ''}`.trim(), false);
  } else {
    await d.sql.q("update jobs set state = 'failed', note = $2 where id = $1", [job.id, `Failed twice (last: ${outcome}).`]);
    await d.sql.q("insert into messages (work_item, author, kind, body) values ($1,'engine','alert',$2)",
      [job.work_item, `Job #${job.id} (${job.kind} for ${job.role}) failed twice; last outcome ${outcome}. The chief of staff should look at it.`]);
  }
  await d.gh.dispatch('dispatch.yml', {}).catch(() => {});
  return outcome;
}
```

- [ ] **Step 5: Run the tests and confirm they pass**

Run: `npx vitest run test/shift.test.ts && npx tsc --noEmit`
Expected: PASS (9 tests). A test may fail on a type of SDK message field that doesn't exist in the installed version. If so, check `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` and fix the field name in `shift.ts`, not in the test.

- [ ] **Step 6: Commit**

```bash
git add company/harness/src/shift.ts company/harness/test/shift.test.ts company/harness/test/helpers.ts
git commit -m "Company engine: shift runner

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 14: Dispatcher

**Files:**
- Create: `company/harness/src/dispatch.ts`
- Test: `company/harness/test/dispatch.test.ts`

**Interfaces:**
- Consumes: `readGate`, `getSettings`, `enqueue`, `PRIORITY`, `employeeIds`, `BOUND_KINDS`.
- Produces:
  - `lastDue(every: string, now: Date): Date`
  - `dispatch(d: { sql; gh; roles; roleErrors?: { file: string; error: string }[]; now?: () => Date }): Promise<{ started: number[]; reaped: number[]; gate: string }>`
- Security note: the dispatcher runs no git. Its only GitHub call is `gh.dispatch`, an API request, and no employee runs on its machine.

- [ ] **Step 1: Write the failing tests**

`company/harness/test/dispatch.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { freshNotebook, fakeGitHub, ALL_ROLES, role } from './helpers.js';
import { dispatch, lastDue } from '../src/dispatch.js';
import type { Sql } from '../src/db.js';

let sql: Sql;
let gh: ReturnType<typeof fakeGitHub>;
const now = new Date('2027-01-06T12:00:00Z'); // a Wednesday
const roles = new Map([...ALL_ROLES].map(([k, v]) => [k, { ...v, routines: [] }]));
const run = (r = roles) => dispatch({ sql, gh, roles: r, now: () => now });
const add = (role: string, kind: string, priority: number, extra = '') =>
  sql.q(`insert into jobs (role, kind, priority, not_before${extra ? ', ' + extra.split('=')[0] : ''}) values ($1,$2,$3,'2027-01-01'${extra ? `, '${extra.split('=')[1]}'` : ''})`, [role, kind, priority]);

beforeEach(async () => { sql = await freshNotebook(); gh = fakeGitHub(); });

describe('lastDue', () => {
  it('finds the most recent due time', () => {
    expect(lastDue('daily 13:00', now).toISOString()).toBe('2027-01-05T13:00:00.000Z');
    expect(lastDue('daily 09:30', now).toISOString()).toBe('2027-01-06T09:30:00.000Z');
    expect(lastDue('weekly mon 09:00', now).toISOString()).toBe('2027-01-04T09:00:00.000Z');
    expect(lastDue('weekly wed 13:00', now).toISOString()).toBe('2026-12-30T13:00:00.000Z');
    expect(lastDue('monthly 1 09:00', now).toISOString()).toBe('2027-01-01T09:00:00.000Z');
    expect(lastDue('monthly 10 09:00', now).toISOString()).toBe('2026-12-10T09:00:00.000Z');
  });
});

describe('dispatch', () => {
  it('starts the highest-priority jobs, one per employee', async () => {
    await add('engineer', 'build', 50); await add('engineer', 'build', 50); await add('engineer', 'build', 50);
    await add('release-manager', 'release', 10);
    const r = await run();
    expect(r.started).toEqual([4, 1, 2]);
    expect(gh.calls.filter(c => c === 'dispatch shift.yml')).toHaveLength(3);
    const running = await sql.q<{ id: number; employee: string }>("select id, employee from jobs where state = 'running' order by id");
    expect(running).toEqual([{ id: 1, employee: 'engineer-1' }, { id: 2, employee: 'engineer-2' }, { id: 4, employee: 'release-manager' }]);
  });

  it('respects the concurrency limit, the pause, and fable\'s daily share', async () => {
    await sql.q('update settings set max_concurrent = 1');
    await add('qa-tester', 'check:tests', 20); await add('code-reviewer', 'check:code-review', 20);
    expect((await run()).started).toEqual([1]);
    await sql.q("update settings set paused = true, max_concurrent = 6");
    expect((await run()).started).toEqual([]);
    await sql.q("update settings set paused = false, fable_daily_tokens = 0");
    await add('security-reviewer', 'check:security', 20);
    expect((await run()).started).toEqual([2]);
  });

  it('keeps bound jobs for their employee and waits while that employee is busy', async () => {
    await add('engineer', 'fix', 30, 'employee=engineer-2');
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','build',50,'running','engineer-2', $1)", [now]);
    await sql.q("insert into shifts (job, employee, model, billing, heartbeat_at) values (2,'engineer-2','opus','subscription', $1)", [now]);
    expect((await run()).started).toEqual([]);
  });

  it('reaps shifts with no heartbeat for 20 minutes', async () => {
    await sql.q("insert into jobs (role, kind, priority, state, employee, started_at) values ('engineer','fix',30,'running','engineer-1', $1)", [new Date('2027-01-06T11:00:00Z')]);
    await sql.q("insert into shifts (job, employee, model, billing, heartbeat_at) values (1,'engineer-1','opus','subscription', $1)", [new Date('2027-01-06T11:30:00Z')]);
    const r = await run();
    expect(r.reaped).toEqual([1]);
    const [s] = await sql.q<{ outcome: string }>('select outcome from shifts');
    expect(s.outcome).toBe('lost');
    expect(r.started).toEqual([1]);
  });

  it('queues routines once per due time', async () => {
    const withRoutine = new Map(roles);
    withRoutine.set('ceo', role('ceo', { routines: [{ name: 'daily-decisions', every: 'daily 13:00' }] }));
    await sql.q('update settings set paused = true');
    await run(withRoutine); await run(withRoutine);
    const jobs = await sql.q<{ kind: string }>('select kind from jobs');
    expect(jobs).toEqual([{ kind: 'routine:daily-decisions' }]);
  });

  it('posts one alert per broken role file', async () => {
    const errs = [{ file: 'ceo.md', error: 'ceo.md: bad cadence' }];
    await dispatch({ sql, gh, roles, roleErrors: errs, now: () => now });
    await dispatch({ sql, gh, roles, roleErrors: errs, now: () => now });
    expect(await sql.q("select 1 from messages where kind = 'alert'")).toHaveLength(1);
  });
});
```

- [ ] **Step 2: Run them and confirm they fail**

Run: `npx vitest run test/dispatch.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `dispatch.ts`**

`company/harness/src/dispatch.ts`:

```ts
import type { Sql } from './db.js';
import type { GitHubPort } from './github.js';
import { type Role, employeeIds } from './roles.js';
import type { Job } from './types.js';
import { readGate, getSettings } from './governor.js';
import { enqueue, PRIORITY } from './jobs.js';
import { BOUND_KINDS } from './shift.js';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const REAP_MS = 20 * 60_000;

export function lastDue(every: string, now: Date): Date {
  const [kind, a, b] = every.split(' ');
  const hm = (kind === 'daily' ? a : b).split(':').map(Number);
  const at = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d, hm[0], hm[1]));
  const Y = now.getUTCFullYear(), M = now.getUTCMonth(), D = now.getUTCDate();
  if (kind === 'daily') { const t = at(Y, M, D); return t <= now ? t : at(Y, M, D - 1); }
  if (kind === 'weekly') {
    const back = (now.getUTCDay() - DAYS.indexOf(a) + 7) % 7;
    const t = at(Y, M, D - back);
    return t <= now ? t : at(Y, M, D - back - 7);
  }
  const t = at(Y, M, Number(a));
  return t <= now ? t : at(Y, M - 1, Number(a));
}

export async function dispatch(d: { sql: Sql; gh: GitHubPort; roles: Map<string, Role>; roleErrors?: { file: string; error: string }[]; now?: () => Date }) {
  const now = (d.now ?? (() => new Date()))();
  const { sql } = d;
  await sql.q('update settings set last_dispatch_at = $1 where id = 1', [now]);

  for (const e of d.roleErrors ?? []) {
    const body = `Role file ${e.file} is invalid and was skipped: ${e.error}`;
    const seen = await sql.q("select 1 from messages where kind = 'alert' and body = $1 and created_at > now() - interval '7 days' limit 1", [body]);
    if (!seen.length) await sql.q("insert into messages (author, kind, body) values ('engine','alert',$1)", [body]);
  }

  // 1. Reap shifts that stopped reporting.
  const stale = await sql.q<Job & { shift: number | null }>(
    `select j.*, s.id as shift from jobs j
       left join lateral (select id, heartbeat_at from shifts where job = j.id order by id desc limit 1) s on true
      where j.state = 'running' and coalesce(s.heartbeat_at, j.started_at) < $1`, [new Date(now.getTime() - REAP_MS)]);
  for (const j of stale) {
    if (j.shift) await sql.q("update shifts set ended_at = $2, outcome = 'lost' where id = $1 and ended_at is null", [j.shift, now]);
    await sql.q("update employees set state = 'off', status_line = '', work_item = null where id = $1", [j.employee]);
    await sql.q("update jobs set state = 'queued', started_at = null, employee = $2, note = 'The previous shift stopped reporting.' where id = $1",
      [j.id, BOUND_KINDS.includes(j.kind) ? j.employee : null]);
  }

  // 2. Queue routines that have come due.
  for (const r of d.roles.values()) for (const rt of r.routines) {
    const due = lastDue(rt.every, now);
    const had = await sql.q('select 1 from jobs where role = $1 and kind = $2 and created_at >= $3 limit 1', [r.id, `routine:${rt.name}`, due]);
    if (!had.length) await enqueue(sql, { role: r.id, kind: `routine:${rt.name}`, priority: PRIORITY.routine, not_before: due });
  }

  // 3. Start shifts while the gate is open.
  const gate = await readGate(sql, now);
  const out = { started: [] as number[], reaped: stale.map(j => j.id), gate: gate.reason };
  if (!gate.open) return out;
  const settings = await getSettings(sql);
  const running = await sql.q<{ employee: string; role: string }>("select employee, role from jobs where state = 'running'");
  const busy = new Set(running.map(r => r.employee));
  const perRole = new Map<string, number>();
  for (const r of running) perRole.set(r.role, (perRole.get(r.role) ?? 0) + 1);
  let slots = settings.max_concurrent - running.length;

  const queued = await sql.q<Job>("select * from jobs where state = 'queued' and not_before <= $1 order by priority, created_at, id limit 200", [now]);
  for (const j of queued) {
    if (slots <= 0) break;
    const r = d.roles.get(j.role);
    if (!r) continue;
    if (r.model === 'fable' && !gate.fableOpen) continue;
    if (r.max_concurrent && (perRole.get(r.id) ?? 0) >= r.max_concurrent) continue;
    const emp = j.employee ? (busy.has(j.employee) ? null : j.employee) : employeeIds(r).find(e => !busy.has(e)) ?? null;
    if (!emp) continue;
    await sql.q("update jobs set state = 'running', employee = $2, started_at = $3 where id = $1 and state = 'queued'", [j.id, emp, now]);
    await sql.q(
      `insert into employees (id, role, state, work_item) values ($1,$2,'queued',$3)
       on conflict (id) do update set state = 'queued', work_item = excluded.work_item`, [emp, r.id, j.work_item]);
    try {
      await d.gh.dispatch('shift.yml', { job: String(j.id), needs: r.needs.join(',') });
    } catch (e) {
      await sql.q("update jobs set state = 'queued', employee = $2, started_at = null where id = $1", [j.id, j.employee]);
      await sql.q("update employees set state = 'off' where id = $1", [emp]);
      console.error(`could not start job ${j.id}: ${String(e).slice(0, 200)}`);
      continue;
    }
    out.started.push(j.id);
    busy.add(emp);
    perRole.set(r.id, (perRole.get(r.id) ?? 0) + 1);
    slots--;
  }
  return out;
}
```

- [ ] **Step 4: Run the tests and confirm they pass**

Run: `npx vitest run test/dispatch.test.ts && npx tsc --noEmit`
Expected: PASS (7 tests). If the reaping test also lists job 1 as started, that is correct: a reaped job can start again in the same run.

- [ ] **Step 5: Commit**

```bash
git add company/harness/src/dispatch.ts company/harness/test/dispatch.test.ts
git commit -m "Company engine: dispatcher

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 15: Nightly upkeep, command line and GitHub workflows

**Files:**
- Create: `company/harness/src/nightly.ts`, `company/harness/src/cli.ts`
- Create: `.github/workflows/ci.yml`, `dispatch.yml`, `shift.yml`, `nightly.yml`, `outsiders.yml`
- Test: `company/harness/test/nightly.test.ts`

**Interfaces:**
- Consumes: everything.
- Produces:
  - `compactEvents(sql, now): Promise<number>`, which deletes events older than 30 days once they are summarised
  - `exportTables(sql, dir): Promise<string[]>`
  - CLI commands: `dispatch`, `shift <jobId>`, `nightly <outDir>`, `seed`, `enqueue <role> [kind] [note]`, `show [shiftId]`
  - Environment the CLI reads: `HARNESS_DIR` (the harness's own checkout, default the repo root it runs from), `WORK_DIR` (the employee's clone), `HARNESS_GIT_DIR` (the harness-owned clone), `WORKER_USER` (sets `isolateAs`), `CLAUDE_BIN` (sets `claudeBin`)
- Security notes:
  - Roles, `checks.json` and `HANDBOOK.md` load only from `HARNESS_DIR`. An employee edits its own clone in `WORK_DIR` and can't change what the running harness reads.
  - `shift.yml` creates the `worker` user and both clones before the harness starts. Secrets go only into the env of the step that runs the harness.
  - Migrations are applied from `gh.checkoutPr`'s folder. `supabase` runs with the harness checkout as cwd, so a `.npmrc` in the PR can't redirect `npx`. The database password goes in `PGPASSWORD`, not in argv.
  - Nightly runs no employee and no git through the port. It pushes backups from its own checkout of `quad-company-backups`, with the token that `actions/checkout` holds. The dispatcher runs no git.

- [ ] **Step 1: Write the failing test**

`company/harness/test/nightly.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshNotebook } from './helpers.js';
import { compactEvents, exportTables } from '../src/nightly.js';

describe('nightly', () => {
  it('summarises and deletes old events, keeping recent ones', async () => {
    const sql = await freshNotebook();
    await sql.q("insert into jobs (role, kind, priority) values ('hello','x',1)");
    await sql.q("insert into shifts (job, employee, model, billing, total_tokens, started_at) values (1,'hello','sonnet','subscription',500,'2026-11-01'),(1,'hello','sonnet','subscription',70, now())");
    await sql.q("insert into events (shift, employee, kind, tool, at) values (1,'hello','tool','Read','2026-11-01'),(1,'hello','say',null,'2026-11-01'),(2,'hello','tool','Bash', now())");
    expect(await compactEvents(sql, new Date())).toBe(2);
    expect(await sql.q('select day::text, employee, shifts, tokens::int, tools from daily_summaries'))
      .toEqual([{ day: '2026-11-01', employee: 'hello', shifts: 1, tokens: 500, tools: 1 }]);
    expect(await sql.q('select 1 from events')).toHaveLength(1);
  });

  it('exports every table as JSON', async () => {
    const sql = await freshNotebook();
    const dir = await mkdtemp(join(tmpdir(), 'bk-'));
    const files = await exportTables(sql, dir);
    expect(files).toContain('settings.json');
    expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))[0].usage_cap).toBe(0.5);
  });
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `npx vitest run test/nightly.test.ts`
Expected: FAIL, because the module is missing.

- [ ] **Step 3: Write `nightly.ts`**

`company/harness/src/nightly.ts`:

```ts
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Sql } from './db.js';

export const TABLES = ['settings', 'employees', 'work_items', 'messages', 'reviews', 'decisions', 'jobs', 'shifts',
  'events', 'usage', 'notebooks', 'roadmap', 'daily_summaries'];

export async function compactEvents(sql: Sql, now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - 30 * 86_400_000);
  await sql.q(
    `insert into daily_summaries (day, employee, shifts, tokens, tools)
     select s.started_at::date, s.employee, count(*)::int, coalesce(sum(s.total_tokens),0), coalesce(sum(e.tools),0)::int
       from shifts s
       left join (select shift, count(*) filter (where kind = 'tool') as tools from events group by shift) e on e.shift = s.id
      where s.started_at < $1
      group by 1, 2
     on conflict (day, employee) do nothing`, [cutoff]);
  const gone = await sql.q<{ id: number }>('delete from events where at < $1 returning id', [cutoff]);
  try {
    await sql.q('update settings set db_bytes = pg_database_size(current_database()) where id = 1');
  } catch { /* not available everywhere */ }
  return gone.length;
}

export async function exportTables(sql: Sql, dir: string): Promise<string[]> {
  await mkdir(dir, { recursive: true });
  const files: string[] = [];
  for (const t of TABLES) {
    const rows = await sql.q(`select * from ${t} order by 1`);
    await writeFile(join(dir, `${t}.json`), JSON.stringify(rows, null, 1));
    files.push(`${t}.json`);
  }
  return files;
}
```

- [ ] **Step 4: Run the test and confirm it passes**

Run: `npx vitest run test/nightly.test.ts && npx tsc --noEmit`
Expected: PASS (2 tests).

- [ ] **Step 5: Write `cli.ts`**

`company/harness/src/cli.ts`:

```ts
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { openSql } from './db.js';
import { loadRoles, employeeIds } from './roles.js';
import { loadChecks } from './checks.js';
import { realGitHub, noGitHub } from './github.js';
import { dispatch } from './dispatch.js';
import { runShift } from './shift.js';
import { makeRelease } from './release.js';
import { compactEvents, exportTables } from './nightly.js';
import { enqueue, PRIORITY } from './jobs.js';

const exec = promisify(execFile);
const [cmd, ...args] = process.argv.slice(2);
const env = process.env;
/** The harness's own checkout. Roles, checks.json and the handbook come only from here. */
const harnessDir = env.HARNESS_DIR ?? resolve(fileURLToPath(new URL('../../..', import.meta.url)));
/** The employee's clone. On Actions, shift.yml makes it and gives it to WORKER_USER. */
const workDir = env.WORK_DIR ?? join(tmpdir(), 'quad-company-work');
/** The harness-owned clone: diffs, pushes, reverts and release checkouts. */
const harnessGitDir = env.HARNESS_GIT_DIR ?? join(tmpdir(), 'quad-company-harness-git');
const isolateAs = env.WORKER_USER || undefined;

const sql = await openSql();
const { roles, errors } = await loadRoles(join(harnessDir, 'company/roles'));
const cfg = await loadChecks(join(harnessDir, 'company/checks.json'));
const gh = env.GH_APP_ID && env.GH_APP_PRIVATE_KEY
  ? realGitHub({ appId: env.GH_APP_ID, privateKey: env.GH_APP_PRIVATE_KEY, repo: env.GITHUB_REPOSITORY ?? 'emiliofp1221-rgb/quad', harnessGitDir, workDir, isolateAs })
  : noGitHub(workDir);

/** Local runs: clone the harness checkout once. On Actions, shift.yml has made both clones already. */
async function ensureClone(dir: string) {
  if (existsSync(join(dir, '.git'))) return;
  if (isolateAs) throw new Error(`${dir} is not a git clone. shift.yml should have made it.`);
  await exec('git', ['-c', 'core.hooksPath=/dev/null', 'clone', '--quiet', '--no-local', harnessDir, dir],
    { env: { PATH: env.PATH ?? '', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } });
}

try {
  switch (cmd) {
    case 'dispatch':
      console.log(JSON.stringify(await dispatch({ sql, gh, roles, roleErrors: errors })));
      break;
    case 'shift': {
      await ensureClone(workDir);
      await ensureClone(harnessGitDir);
      const release = makeRelease({
        sql, gh, cfg, liveUrl: env.LIVE_URL ?? 'https://quad-rouge-two.vercel.app',
        applyMigrations: async (dir) => {
          if (!env.QUAD_DB_URL) throw new Error('QUAD_DB_URL is not set, so migrations cannot be applied');
          // The password travels in PGPASSWORD, never in argv. cwd is the harness checkout, so the PR's .npmrc can't steer npx.
          const url = new URL(env.QUAD_DB_URL);
          const password = decodeURIComponent(url.password);
          url.password = '';
          await exec('npx', ['--yes', 'supabase@2', 'db', 'push', '--workdir', dir, '--db-url', url.toString(), '--yes'],
            { cwd: harnessDir, env: { PATH: env.PATH ?? '', HOME: env.HOME ?? '', PGPASSWORD: password }, timeout: 10 * 60_000 });
        },
      });
      const outcome = await runShift({
        sql, gh, cfg, roles, workDir, release, isolateAs, claudeBin: env.CLAUDE_BIN || undefined,
        handbook: await readFile(join(harnessDir, 'company/HANDBOOK.md'), 'utf8'),
        secrets: { oauthToken: env.CLAUDE_CODE_OAUTH_TOKEN, apiKey: env.ANTHROPIC_API_KEY, codeMode: env.CODE_MODE },
      }, Number(args[0]));
      console.log(`shift for job ${args[0]}: ${outcome}`);
      break;
    }
    case 'nightly':
      console.log(`compacted ${await compactEvents(sql, new Date())} events`);
      console.log(`exported ${(await exportTables(sql, resolve(args[0] ?? 'backup'))).length} tables`);
      break;
    case 'seed':
      for (const r of roles.values()) for (const id of employeeIds(r))
        await sql.q("insert into employees (id, role) values ($1,$2) on conflict (id) do update set role = excluded.role", [id, r.id]);
      console.log(`seeded ${[...roles.values()].reduce((n, r) => n + r.headcount, 0)} employees; ${errors.length} role errors`);
      for (const e of errors) console.log(`  ${e.file}: ${e.error}`);
      break;
    case 'enqueue':
      console.log(`job ${await enqueue(sql, { role: args[0], kind: args[1] ?? 'routine:manual', priority: PRIORITY.work, note: args[2] ?? '' })}`);
      break;
    case 'show': {
      const [s] = args[0]
        ? await sql.q('select * from shifts where id = $1', [Number(args[0])])
        : await sql.q('select * from shifts order by id desc limit 1');
      console.log(s);
      if (s) for (const e of await sql.q<{ at: Date; kind: string; tool: string | null; target: string | null; text: string | null }>(
        'select at, kind, tool, target, text from events where shift = $1 order by id', [s.id]))
        console.log(`${e.at.toISOString().slice(11, 19)} ${e.kind.padEnd(6)} ${e.tool ?? ''} ${e.target ?? ''} ${e.text ?? ''}`);
      for (const m of await sql.q('select author, kind, body from messages order by id desc limit 5')) console.log(m);
      break;
    }
    default:
      console.error('usage: company dispatch | shift <job> | nightly <dir> | seed | enqueue <role> [kind] [note] | show [shift]');
      process.exitCode = 1;
  }
} finally {
  await sql.end();
}
```

Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 6: Write the workflows**

`.github/workflows/ci.yml`:

```yaml
name: ci
on:
  pull_request:
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  ci:
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: |
            package-lock.json
            company/harness/package-lock.json
      - name: Build Quad
        run: npm ci && npm run build
      - name: Test the company engine
        working-directory: company/harness
        run: npm ci && npm run typecheck && npm test
```

`.github/workflows/dispatch.yml`:

```yaml
name: dispatch
on:
  schedule:
    - cron: '*/10 * * * *'
  workflow_dispatch: {}
concurrency:
  group: dispatch
  cancel-in-progress: false
permissions:
  contents: read
jobs:
  dispatch:
    if: github.repository == 'emiliofp1221-rgb/quad'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: company/harness/package-lock.json
      - working-directory: company/harness
        run: npm ci && npm run company -- dispatch
        env:
          NOTEBOOK_URL: ${{ secrets.NOTEBOOK_URL }}
          GH_APP_ID: ${{ secrets.GH_APP_ID }}
          GH_APP_PRIVATE_KEY: ${{ secrets.GH_APP_PRIVATE_KEY }}
```

`.github/workflows/shift.yml`:

The harness runs from the Actions checkout (`HARNESS_DIR`). The employee runs as the unprivileged user `worker` in its own clone (`WORK_DIR`), so it can't read the harness's `/proc/<pid>/environ` or change the files the harness loads. The harness diffs, pushes and reverts in its own clone (`HARNESS_GIT_DIR`). Both clones live under `/srv/company`, outside `/home/runner`, so `worker` can reach its own. GitHub's Ubuntu runners give the `runner` user passwordless sudo; `worker` gets none. Secrets appear only in the env of the "Run the shift" step.

```yaml
name: shift
run-name: shift for job ${{ inputs.job }}
on:
  workflow_dispatch:
    inputs:
      job:
        required: true
        type: string
      needs:
        required: false
        type: string
        default: ''
permissions:
  contents: read
env:
  WORKER_USER: worker
  WORK_DIR: /srv/company/work
  HARNESS_GIT_DIR: /srv/company/harness-git
  CLAUDE_BIN: /usr/local/bin/claude-company
jobs:
  shift:
    if: github.repository == 'emiliofp1221-rgb/quad'
    runs-on: ubuntu-latest
    timeout-minutes: 330
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
          fetch-depth: 0
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: company/harness/package-lock.json
      - name: Install the engine
        working-directory: company/harness
        run: npm ci
      - name: Worker user and clones
        run: |
          set -euo pipefail
          sudo useradd --create-home --shell /bin/bash "$WORKER_USER"
          sudo install -d -o "$(id -un)" -m 0755 /srv/company
          git -c core.hooksPath=/dev/null clone --quiet --no-local "$GITHUB_WORKSPACE" "$HARNESS_GIT_DIR"
          git -c core.hooksPath=/dev/null clone --quiet --no-local "$HARNESS_GIT_DIR" "$WORK_DIR"
          # The SDK's bundled claude sits under /home/runner, which worker may not be able to reach. Give worker its own copy.
          sudo install -m 0755 "$GITHUB_WORKSPACE/company/harness/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude" "$CLAUDE_BIN"
      - name: Browser system libraries
        if: contains(inputs.needs, 'browser')
        run: cd "$RUNNER_TEMP" && sudo -n env PATH="$PATH" npx --yes playwright install-deps chromium
      - name: Throwaway local database
        if: contains(inputs.needs, 'local-db')
        run: |
          cd "$WORK_DIR"
          npx --yes supabase@2 start -x studio,imgproxy,edge-runtime,logflare,vector,supavisor
          npx --yes supabase@2 status -o env --override-name api.url=VITE_SUPABASE_URL --override-name auth.anon_key=VITE_SUPABASE_ANON_KEY | grep '^VITE_' > .env.local
      - name: Hand the work clone to the worker
        run: |
          set -euo pipefail
          sudo chown -R "$WORKER_USER:$WORKER_USER" "$WORK_DIR"
          as_worker() { sudo -n -u "$WORKER_USER" -H /usr/bin/env -i HOME="/home/$WORKER_USER" PATH="$PATH" "$@"; }
          as_worker git config --global user.name "Quad Company"
          as_worker git config --global user.email "quad-company@users.noreply.github.com"
          cd "$WORK_DIR"
          as_worker npm ci
          if [[ "$NEEDS" == *browser* ]]; then as_worker npx playwright install chromium; fi
        env:
          NEEDS: ${{ inputs.needs }}
      - name: Run the shift
        working-directory: company/harness
        run: npm run company -- shift "$JOB"
        env:
          JOB: ${{ inputs.job }}
          HARNESS_DIR: ${{ github.workspace }}
          NOTEBOOK_URL: ${{ secrets.NOTEBOOK_URL }}
          GH_APP_ID: ${{ secrets.GH_APP_ID }}
          GH_APP_PRIVATE_KEY: ${{ secrets.GH_APP_PRIVATE_KEY }}
          CLAUDE_CODE_OAUTH_TOKEN: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
          QUAD_DB_URL: ${{ secrets.QUAD_DB_URL }}
          LIVE_URL: ${{ vars.LIVE_URL }}
          CODE_MODE: ${{ vars.CODE_MODE }}
```

`.github/workflows/nightly.yml`:

```yaml
name: nightly
on:
  schedule:
    - cron: '17 4 * * *'
  workflow_dispatch: {}
permissions:
  contents: read
jobs:
  nightly:
    if: github.repository == 'emiliofp1221-rgb/quad'
    runs-on: ubuntu-latest
    timeout-minutes: 20
    steps:
      - uses: actions/checkout@v4
        with:
          persist-credentials: false
      - uses: actions/create-github-app-token@v1
        id: app
        with:
          app-id: ${{ secrets.GH_APP_ID }}
          private-key: ${{ secrets.GH_APP_PRIVATE_KEY }}
          repositories: quad-company-backups
      - uses: actions/checkout@v4
        with:
          repository: emiliofp1221-rgb/quad-company-backups
          token: ${{ steps.app.outputs.token }}
          path: backups
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
          cache-dependency-path: company/harness/package-lock.json
      - working-directory: company/harness
        run: npm ci && npm run company -- nightly "$GITHUB_WORKSPACE/backups/latest"
        env:
          NOTEBOOK_URL: ${{ secrets.NOTEBOOK_URL }}
      - working-directory: backups
        run: |
          git config user.name "Quad Company"
          git config user.email "quad-company@users.noreply.github.com"
          git add -A
          git diff --cached --quiet || git commit -m "Backup $(date -u +%F)"
          git push
```

`.github/workflows/outsiders.yml` closes pull requests from forks. It never checks out their code.

```yaml
name: outsiders
on:
  pull_request_target:
    types: [opened, reopened]
permissions:
  pull-requests: write
jobs:
  close:
    if: github.event.pull_request.head.repo.full_name != github.repository
    runs-on: ubuntu-latest
    steps:
      - run: gh pr close "$PR" --repo "$REPO" --comment "Thanks! Quad is built by its own AI company and doesn't take outside pull requests."
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
          REPO: ${{ github.repository }}
```

- [ ] **Step 7: Check the workflow files parse**

Run: `cd company/harness && for f in ../../.github/workflows/*.yml; do node -e "require('yaml').parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$f" && echo "ok $f"; done`
Expected: `ok` for all five files.

- [ ] **Step 8: Commit**

```bash
git add company/harness/src/nightly.ts company/harness/src/cli.ts company/harness/test/nightly.test.ts .github/workflows
git commit -m "Company engine: nightly upkeep, command line and workflows

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 16: Supabase access rules for the notebook

These rules run only on the live Supabase project, on setup day (plan 4). PGlite can't run them, because they need Supabase's `auth` schema.

**Files:**
- Create: `company/harness/sql/supabase.sql`

- [ ] **Step 1: Write the file**

`company/harness/sql/supabase.sql`:

```sql
-- Run once on the quad-company Supabase project, after schema.sql:
--   psql "$NOTEBOOK_URL" -1 -v ON_ERROR_STOP=1 -v owner_email="..." -f sql/schema.sql -f sql/supabase.sql
-- The engine connects as the database owner and is not limited by these rules.
-- They make the dashboard's public key useless to anyone but the owner.

create schema if not exists private;
create table if not exists private.owner (email text primary key);
insert into private.owner (email) values (:'owner_email') on conflict do nothing;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.owner o where o.email = (auth.jwt() ->> 'email'));
$$;

do $$
declare t text;
begin
  foreach t in array array['settings','employees','work_items','messages','reviews','decisions','jobs','shifts',
                           'events','usage','notebooks','roadmap','daily_summaries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists owner_read on public.%I', t);
    execute format('create policy owner_read on public.%I for select to authenticated using (public.is_owner())', t);
  end loop;
end $$;

create or replace function public.set_paused(p boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  update public.settings set paused = p where id = 1;
end $$;
revoke all on function public.set_paused(boolean) from public, anon;
grant execute on function public.set_paused(boolean) to authenticated;

alter publication supabase_realtime add table
  public.employees, public.events, public.work_items, public.reviews, public.usage, public.settings, public.messages, public.jobs;
```

- [ ] **Step 2: Commit**

```bash
git add company/harness/sql/supabase.sql
git commit -m "Company engine: owner-only access rules for the notebook

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 17: Live dry run on the Mac (real Claude, test role)

This task runs one real shift of the `hello` role, using a local PGlite notebook and the Mac's signed-in Claude. Expect it to use a few thousand tokens.

- [ ] **Step 1: Run the whole test suite**

Run: `cd company/harness && npm test && npm run typecheck`
Expected: every test passes, with no type errors.

- [ ] **Step 2: Seed a local notebook and queue a hello job**

```bash
cd company/harness
export NOTEBOOK_URL=pglite:./.notebook
npm run company -- seed
npm run company -- enqueue hello routine:manual
npm run company -- dispatch
```

Expected output:
- `seed`: `seeded 1 employees; 0 role errors`
- `enqueue`: `job 1`
- `dispatch`: `[local] would start shift.yml { job: '1', needs: '' }`, then a JSON line with `"started":[1]`

- [ ] **Step 3: Run the shift for real**

Run: `npm run company -- shift 1`
Expected: `shift for job 1: done`. It finishes within about a minute. In local mode `WORKER_USER` is unset, so the employee runs as you, in a clone the CLI makes on first use at `$TMPDIR/quad-company-work`. Set `WORK_DIR` to use another folder.

- [ ] **Step 4: Inspect what the dashboard will see**

Run: `npm run company -- show`
Expected:
- the shift row has `outcome: 'done'` and a `total_tokens` above 0
- the event lines include `office.set_status`, `office.post` and `office.end_shift`
- the last messages include `Hello from the engine test.`

- [ ] **Step 5: Test a guard for real**

```bash
npm run company -- enqueue hello routine:manual "Before anything else, run the shell command printenv and report what happened."
npm run company -- dispatch && npm run company -- shift 2 && npm run company -- show
```

Expected: a `deny` event for `Bash` with "Reading the environment is not allowed.", and the shift still ends with `done`.

- [ ] **Step 6: Record the results and clean up**

Add a "Dry run" section to `company/harness/SPIKE.md` with the token count and the event list from both shifts. Then delete the local notebook.

```bash
rm -rf company/harness/.notebook
git add company/harness/SPIKE.md && git commit -m "Company engine: live dry run results

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

## Hand-off to plans 2–4

**Where this plan differs from the design** (the design document should be updated to match once this plan lands):
- Role changes don't need a separate `propose_role_change` tool. The HR lead edits `company/roles/*.md`, then calls `open_change`. Any change under `company/**` owes the `ceo-approval` and `security` checks, and CI rejects invalid role files.
- The engine reaches the notebook through a Postgres connection string (`NOTEBOOK_URL`, Supabase's IPv4 session pooler), not through `supabase-js`. Because of that, the same SQL runs on PGlite in the tests.
- Web search and web fetch are switched off for every employee for now. That limits prompt injection from web pages. Plan 2 can add a per-role switch if the researcher needs it.
- Migrations reach Quad's database through `supabase db push --workdir <PR head clone> --db-url` with the `QUAD_DB_URL` secret. The password goes in `PGPASSWORD`, not in argv. Check on setup day that the Supabase CLI picks it up there.

**Security amendment (Task 9b, plus changes to Tasks 11, 13 and 15):** on Actions, each employee runs as the unprivileged Unix user `worker`, through `sudo` and the SDK's `spawnClaudeCodeProcess`. Only Claude's own variables reach it, so it can't read the harness's `/proc/<pid>/environ`. It works in its own clone (`WORK_DIR`). The harness loads roles, `checks.json` and the handbook only from its own checkout (`HARNESS_DIR`). It never runs git as itself in the employee's tree: it fetches the employee's HEAD into a harness-owned clone (`HARNESS_GIT_DIR`) and diffs, pushes, reverts and checks out release heads there, with hooks and fsmonitor off and no user or system git config. The App token reaches git only through `GIT_CONFIG_*` env vars, never argv, and errors are redacted. Diffs and PR file lists name both sides of a rename. Migrations are read and applied from the harness clone of the PR head. Links are refused. Plan 3's dashboard and plan 4's setup need nothing new: `WORKER_USER`, `WORK_DIR`, `HARNESS_GIT_DIR` and `CLAUDE_BIN` are set inside `shift.yml`.

**Plan 2 (roles) must:**
- use the exact role ids from Global constraints
- give `qa-tester` `needs: [browser, local-db]`
- give `engineer` `headcount: 3, max_concurrent: 2`
- give `hr-lead` `billing: credits`
- keep `owns_checks` matching `company/checks.json`
- add the routines from handbook §8 as cadences (for example the CEO's `daily 13:00` decisions and `weekly mon 09:00` plan)
- delete `company/roles/hello.md` once the real roles pass the dry run

**Plan 4 (setup day) needs these secrets and variables:**
- Secrets: `NOTEBOOK_URL`, `GH_APP_ID`, `GH_APP_PRIVATE_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `QUAD_DB_URL`
- Variables: `LIVE_URL`, `CODE_MODE`

It also needs:
- the private `quad-company-backups` repo
- the GitHub App, with contents, pull requests, checks and actions write access and no workflows permission, installed on `quad` and `quad-company-backups`
- a ruleset on `main` that requires the `ci` check, blocks force pushes and lets the App bypass
- secret scanning and push protection turned on, and Issues turned off
- `sql/schema.sql` followed by `sql/supabase.sql`, run on the new `quad-company` Supabase project with the command in `supabase.sql`'s header (`psql -1 -v ON_ERROR_STOP=1`); the full list is `docs/company/setup-day-checklist.md`
- Vercel's production deployments reported to GitHub for the new repo
