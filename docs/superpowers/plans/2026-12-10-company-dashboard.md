# Quad Company control-room dashboard: implementation plan (plan 3 of 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the owner's live control room in `dashboard/`. It shows who is working on what, the checks on each change in review, the idea board, a timeline per employee, the decision log, and usage against the cap. It also gives the owner four controls: pause and resume, the usage cap, a boost, and ending the boost.

**Architecture:** A static Vite + React app, deployed as its own Vercel project. It talks straight to the `quad-company` Supabase project with the public anon key and the owner's email-link session. All protection comes from row-level security, plus four owner-checked SQL functions, the only writes the owner can make. The page loads one snapshot of the notebook through PostgREST. Supabase Realtime changes trigger a throttled reload, and a 60-second poll backs it up. Pure functions in `src/derive.ts` turn the snapshot into what the page shows, so almost everything is tested without a browser or a network.

**Tech Stack:** Vite 8, React 19, `@supabase/supabase-js` 2, `@fontsource` IBM Plex Sans and Mono, TypeScript 7, vitest 5 with `react-dom/server` for render tests, PGlite (already in `company/harness`) for the SQL and row-level-security tests.

**Spec:** `docs/company/2026-12-10-company-design.md`: §7 (binding: design B, "Control room"), §6 (the notebook and its access rules) and §11 (setup day). Also read:
- the approved mock-up, board B: https://claude.ai/artifact/4NaUFm4hMhLVXApeoZwf9R (file `project/Control.dc.html`)
- `docs/company/setup-day-checklist.md`, steps 13, 20, 22, 30 and 31
- the hand-off section at the end of `docs/superpowers/plans/2026-12-10-company-engine.md`

**What the engine already provides** (plan 1, built):
- `company/harness/sql/schema.sql`: the tables.
- `company/harness/sql/supabase.sql`: `is_owner()`, which needs a confirmed owner email, an `owner_read` select policy on every public table, every table added to `supabase_realtime`, and `set_paused(p)`.
- `company/harness/src/governor.ts`: `effectiveCap`, `maxUtilization` and `setBoost`. The boost runs from 0.5 to 0.9 and lasts until the `seven_day` row's `resets_at` when that is in the future, else 7 days. `recordRateLimit` may end it sooner.
- `company/harness/src/boost.ts`: the CLI `boost [cap]` / `boost off`. A number from 50 to 90 reads as a percent.
- `settings.paused_reason`: set by the breaker in `dispatch.ts`. `settings.releases_paused` and `releases_paused_reason`: set by `release.ts` (I9).
- `LOCKED_GLOBS` in `company/harness/src/checks.ts` already holds `dashboard/**`, so employees can't write here and the release tool refuses changes that touch it.

## Global Constraints

- The dashboard is a static app in `dashboard/` (Vite + React, per spec §7). It has its own `package.json` and `package-lock.json`. Quad's root build and the harness package are untouched, except for the SQL and test files Task 1 names and the parity test in Task 3.
- Dependencies are exactly: `react`, `react-dom`, `@supabase/supabase-js`, `@fontsource/ibm-plex-sans`, `@fontsource/ibm-plex-mono`; dev: `vite`, `@vitejs/plugin-react`, `vitest`, `typescript`, `@types/react`, `@types/react-dom`, `@types/node`. No router, state library, UI kit or chart library.
- Node `>=22.18`: `scripts/check-bundle.ts` runs with Node's built-in type stripping.
- The bundle gets only two settings: `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. No secret may reach `dist/`: `npm run build` fails if `scripts/check-bundle.ts` finds one.
- All protection comes from row-level security in `company/harness/sql/supabase.sql`. The anon key alone reads nothing. A signed-in non-owner reads nothing and can call nothing that writes. The owner reads every table and writes only through `set_paused`, `set_boost`, `clear_boost` and `set_usage_cap`. `usage_report()` runs as the caller, so row-level security limits it.
- Boost semantics match `governor.ts setBoost` exactly: a cap from 0.5 to 0.9, lasting until the next weekly reset (the `seven_day` row's `resets_at` when it is in the future, else now + 7 days). The UI offers 60%, 75% and 90%, with 75% as the default. The usage cap may be set from 10% to 90%.
- `set_paused` clears `paused_reason`. That column only explains a pause the company made itself; the comment in `schema.sql` says so.
- The look follows board B of the mock-up: dark header (`#111827`), page `#F7F8FA`, white cards with `#DCE0E6` borders and 10px radius, IBM Plex Sans and Mono, green, amber, red and grey status chips, a KPI row, the "Everyone, right now" table, checks beside the idea board.
- Phone: at 375px wide, the page has no horizontal page scroll. Wide tables hide secondary columns or scroll inside their own box. Every control is at least 44px tall.
- Times show in the viewer's own time zone. Token days are UTC days, as the governor's daily budget counts them.
- `dashboard/**` and `.github/**` are locked to employees. The owner (this plan's executor) commits them.
- Tests never touch the live Supabase project. SQL is tested on PGlite with a stub of Supabase's `auth` schema and roles.
- Every commit message ends with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## File structure

```
company/harness/
  sql/supabase.sql                    Task 1: set_paused clears paused_reason; set_boost, clear_boost, set_usage_cap, usage_report
  test/supabase-sql.test.ts           Task 1: row-level security and owner-API tests on PGlite
  test/dashboard-usage.test.ts        Task 3: the dashboard reads usage as the governor does
.github/workflows/ci.yml              Task 2: test and build the dashboard on every PR
dashboard/
  package.json, package-lock.json     Task 2
  tsconfig.json, vite.config.ts       Task 2
  index.html                          Task 2: the app
  preview.html                        Task 7: dev-only page on fixture data (not built)
  vercel.json                         Task 2: security headers
  scripts/check-bundle.ts             Task 2: fails the build if dist/ holds a secret
  src/
    vite-env.d.ts, main.tsx, styles.css   Task 2
    App.tsx                           Task 2 (title only), rewritten in Task 8: sign-in gate and live page
    usage.ts                          Task 3: the governor's usage rules on API rows
    format.ts                         Task 3: dates, percentages, token counts
    types.ts                          Task 3: notebook row types and the Snapshot
    roles.ts                          Task 4: role titles, teams and models from company/roles/*.md at build time
    derive.ts                         Task 4: snapshot → headline, people, idea board, checks, timeline text
    data.ts                           Task 5: loadSnapshot, loadTimeline, useNotebook, useTimeline (Realtime + poll)
    actions.ts                        Task 5: the four owner controls and the sign-in link
    Controls.tsx                      Task 6: PauseButton, Limits (usage windows, cap, boost)
    Usage.tsx                         Task 6: usage by employee, work item and day
    Timeline.tsx                      Task 6: one employee's recent events
    Dashboard.tsx                     Task 7: board B, composed
    preview.tsx                       Task 7: dev-only preview on fixture data
    supabase.ts                       Task 8: the client
    SignIn.tsx                        Task 8: sign-in, not-the-owner and waiting screens
  test/
    html.ts, fixture.ts               shared test helpers (Tasks 6 and 4)
    *.test.ts(x)                      one per source file above
docs/company/setup-day-checklist.md   Task 9: steps 13, 20, 22, 30, 31
docs/company/2026-12-10-company-design.md   Task 9: §6 access rules, §7 controls
```

---

### Task 1: The owner's API in the notebook's access rules

The dashboard needs two things the access rules don't have yet: owner writes for the boost and the cap, and one cheap read for usage by employee, work item and day. PostgREST caps responses at 1,000 rows, so summing shifts in the browser would silently undercount. This task adds four functions and their grants. It also makes `set_paused` clear `paused_reason`, and tests every path on PGlite.

**Files:**
- Modify: `company/harness/sql/supabase.sql` (the header's probe 3; the `set_paused` function; the grants)
- Modify: `company/harness/test/supabase-sql.test.ts`

**Interfaces:**
- Produces (called by the dashboard through PostgREST `rpc`):
  - `public.set_paused(p boolean) returns void`: owner only; also sets `paused_reason = null`
  - `public.set_boost(p_cap double precision) returns timestamptz`: owner only; 0.5–0.9; returns `boost_until`
  - `public.clear_boost() returns void`: owner only
  - `public.set_usage_cap(p_cap double precision) returns void`: owner only; 0.1–0.9
  - `public.usage_report() returns jsonb`: runs as the caller, so it returns `{ by_employee: [{employee, today, week, shifts}], by_task: [{work_item, title, tokens, shifts}], by_day: [{day, tokens, shifts}] }`, and empty arrays for anyone but the owner
  - Error messages: `not allowed`; `boost cap must be between 0.5 and 0.9, got <n>`; `usage cap must be between 0.1 and 0.9, got <n>`

- [ ] **Step 1: Write the failing tests**

In `company/harness/test/supabase-sql.test.ts`, replace the first line:

```ts
import { describe, it, expect } from 'vitest';
```

with:

```ts
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { setBoost } from '../src/governor.js';
import type { Sql } from '../src/db.js';
```

Then append this block at the end of the file:

```ts
describe("supabase.sql: the dashboard's owner API", () => {
  const OWNER = '00000000-0000-0000-0000-000000000001';
  const OTHER = '00000000-0000-0000-0000-000000000002';
  let pg: PGlite;

  /** One statement as a signed-in user (or anon), the way PostgREST runs it: a local role and a JWT subject. */
  const as = (who: string, q: string, params: unknown[] = []) => pg.transaction(async tx => {
    await tx.query("select set_config('role', $1, true), set_config('request.jwt.claim.sub', $2, true)",
      [who === 'anon' ? 'anon' : 'authenticated', who === 'anon' ? '' : who]);
    return (await tx.query<Record<string, unknown>>(q, params)).rows;
  });
  const settings = async () => (await pg.query<Record<string, unknown>>('select * from settings')).rows[0];

  beforeEach(async () => {
    pg = new PGlite();
    await pg.exec(STUB);
    await pg.exec((await file('schema.sql')) + '\n' + (await file('supabase.sql')).replace(/:'owner_email'/g, "'owner@example.com'"));
    await pg.exec(`insert into auth.users values ('${OWNER}', 'Owner@Example.com', now()), ('${OTHER}', 'someone@example.com', now())`);
  });
  afterEach(async () => { await pg.close(); });

  it('lets only the owner read, and nobody write directly', async () => {
    expect(await as(OWNER, 'select paused from settings')).toEqual([{ paused: false }]);
    expect(await as(OTHER, 'select paused from settings')).toEqual([]);
    await expect(as('anon', 'select paused from settings')).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, 'update settings set usage_cap = 0.9')).rejects.toThrow(/permission denied/);
    await expect(as(OWNER, "insert into messages (author, body) values ('x', 'x')")).rejects.toThrow(/permission denied/);
  });

  it("pauses and resumes for the owner only, and the owner's choice clears the reason the company paused itself", async () => {
    await pg.exec("update settings set paused = true, paused_reason = 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)'");
    await expect(as(OTHER, 'select public.set_paused(false)')).rejects.toThrow(/not allowed/);
    await expect(as('anon', 'select public.set_paused(false)')).rejects.toThrow(/permission denied/);
    expect(await settings()).toMatchObject({ paused: true });
    await as(OWNER, 'select public.set_paused(false)');
    expect(await settings()).toMatchObject({ paused: false, paused_reason: null });
    await as(OWNER, 'select public.set_paused(true)');
    expect(await settings()).toMatchObject({ paused: true, paused_reason: null });
  });

  it('boosts until the next weekly reset, with the same rules as the CLI', async () => {
    const reset = new Date(Date.now() + 3 * 86_400_000);
    await pg.query("insert into usage (window_type, status, utilization, resets_at) values ('seven_day', 'allowed', 0.4, $1)", [reset]);
    const [{ until }] = await as(OWNER, 'select public.set_boost(0.75) as until');
    expect((until as Date).getTime()).toBe(reset.getTime());
    const s = await settings();
    expect(s.boost_cap).toBeCloseTo(0.75);
    expect((s.boost_until as Date).getTime()).toBe(reset.getTime());
    // The engine's own setBoost, on the same notebook, ends the boost at the same moment.
    const sql: Sql = { q: async (t, p = []) => (await pg.query(t, p)).rows as never, end: async () => {} };
    expect((await setBoost(sql, 0.75, new Date())).getTime()).toBe(reset.getTime());
    for (const bad of [0.95, 0.4]) await expect(as(OWNER, 'select public.set_boost($1)', [bad])).rejects.toThrow(/between 0.5 and 0.9/);
    await expect(as(OTHER, 'select public.set_boost(0.75)')).rejects.toThrow(/not allowed/);
    await expect(as(OTHER, 'select public.clear_boost()')).rejects.toThrow(/not allowed/);
    await as(OWNER, 'select public.clear_boost()');
    expect(await settings()).toMatchObject({ boost_cap: null, boost_until: null });
  });

  it('boosts for 7 days when no weekly reset is known', async () => {
    const before = Date.now();
    const [{ until }] = await as(OWNER, 'select public.set_boost(0.6) as until');
    const ms = (until as Date).getTime() - before;
    expect(ms).toBeGreaterThan(7 * 86_400_000 - 60_000);
    expect(ms).toBeLessThan(7 * 86_400_000 + 60_000);
  });

  it('sets the usage cap from 10% to 90%, for the owner only', async () => {
    await as(OWNER, 'select public.set_usage_cap(0.2)');
    expect((await settings()).usage_cap).toBeCloseTo(0.2);
    for (const bad of [0.05, 0.95]) await expect(as(OWNER, 'select public.set_usage_cap($1)', [bad])).rejects.toThrow(/between 0.1 and 0.9/);
    await expect(as(OTHER, 'select public.set_usage_cap(0.9)')).rejects.toThrow(/not allowed/);
    expect((await settings()).usage_cap).toBeCloseTo(0.2);
  });

  it('does not treat an unconfirmed owner address as the owner', async () => {
    await pg.exec(`update auth.users set email_confirmed_at = null where id = '${OWNER}'`);
    expect(await as(OWNER, 'select public.is_owner() as ok')).toEqual([{ ok: false }]);
    await expect(as(OWNER, 'select public.set_boost(0.75)')).rejects.toThrow(/not allowed/);
  });

  it('opens the dashboard functions to signed-in users only (each checks for the owner, or runs under row-level security)', async () => {
    for (const f of ['public.set_boost(double precision)', 'public.clear_boost()', 'public.set_usage_cap(double precision)', 'public.usage_report()']) {
      const [r] = (await pg.query<{ anon: boolean; auth: boolean }>(
        `select has_function_privilege('anon', '${f}', 'execute') as anon, has_function_privilege('authenticated', '${f}', 'execute') as auth`)).rows;
      expect(r, f).toEqual({ anon: false, auth: true });
    }
  });

  it('sums tokens by employee, work item and UTC day for the owner, and gives anyone else nothing', async () => {
    await pg.exec(`
      insert into work_items (id, kind, title, stage, author) values (12, 'change', 'Counselor invites', 'checks', 'ceo');
      insert into jobs (id, role, kind, priority, work_item) values (1, 'engineer', 'build', 2, 12), (2, 'ceo', 'routine:plan', 5, null);
      insert into shifts (job, employee, model, billing, started_at, total_tokens) values
        (1, 'engineer-1', 'opus', 'subscription', now(), 1000),
        (1, 'engineer-1', 'opus', 'subscription', now() - interval '1 day', 500),
        (2, 'ceo', 'opus', 'subscription', now(), 300),
        (2, 'ceo', 'opus', 'subscription', now() - interval '20 days', 9999);`);
    const [{ r }] = await as(OWNER, 'select public.usage_report() as r');
    const report = r as { by_employee: unknown[]; by_task: unknown[]; by_day: { tokens: number }[] };
    expect(report.by_employee).toEqual([
      { employee: 'engineer-1', today: 1000, week: 1500, shifts: 2 },
      { employee: 'ceo', today: 300, week: 300, shifts: 1 },
    ]);
    expect(report.by_task).toEqual([
      { work_item: 12, title: 'Counselor invites', tokens: 1500, shifts: 2 },
      { work_item: null, title: null, tokens: 300, shifts: 1 },
    ]);
    expect(report.by_day.map(d => d.tokens)).toEqual([500, 1300]);
    expect((await as(OTHER, 'select public.usage_report() as r'))[0].r).toEqual({ by_employee: [], by_task: [], by_day: [] });
  });
});
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd company/harness && npx vitest run test/supabase-sql.test.ts`
Expected: the new tests FAIL: `function public.set_boost(...) does not exist`, `paused_reason` still set after `set_paused(false)`, and so on. The two older tests still pass.

- [ ] **Step 3: Add the functions and grants**

In `company/harness/sql/supabase.sql`:

(a) In the header, replace the line

```
--       3. anon POST /rest/v1/rpc/set_paused  is denied
```

with

```
--       3. anon POST /rest/v1/rpc/set_paused (and set_boost, set_usage_cap)  is denied
```

(b) Replace the whole `set_paused` function:

```sql
create or replace function public.set_paused(p boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  update public.settings set paused = p where id = 1;
end $$;
```

with:

```sql
create or replace function public.set_paused(p boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  -- paused_reason explains a pause the company made itself (the breaker). The owner's own pause or resume replaces it.
  update public.settings set paused = p, paused_reason = null where id = 1;
end $$;

-- The owner's other dashboard controls. Each checks for the owner itself and validates as the engine does.
-- set_boost mirrors governor.ts setBoost: a cap from 0.5 to 0.9 that lasts until the next weekly reset (the seven_day
-- usage row's resets_at when it is in the future, else 7 days from now). recordRateLimit may end it sooner.
create or replace function public.set_boost(p_cap double precision) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare v_reset timestamptz; v_until timestamptz;
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_cap is null or not (p_cap >= 0.5 and p_cap <= 0.9) then
    raise exception 'boost cap must be between 0.5 and 0.9, got %', p_cap;
  end if;
  select resets_at into v_reset from public.usage where window_type = 'seven_day';
  v_until := case when v_reset > now() then v_reset else now() + interval '7 days' end;
  update public.settings set boost_cap = p_cap, boost_until = v_until where id = 1;
  return v_until;
end $$;

create or replace function public.clear_boost() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  update public.settings set boost_cap = null, boost_until = null where id = 1;
end $$;

create or replace function public.set_usage_cap(p_cap double precision) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  if p_cap is null or not (p_cap >= 0.1 and p_cap <= 0.9) then
    raise exception 'usage cap must be between 0.1 and 0.9, got %', p_cap;
  end if;
  update public.settings set usage_cap = p_cap where id = 1;
end $$;

-- The dashboard's usage view: weighted tokens by employee (today and the last 7 days), by work item (7 days) and by
-- day (14 days), in UTC days like the governor. PostgREST returns at most 1000 rows, so the sums are made here.
-- It runs as the caller (no security definer), so row-level security leaves a non-owner empty lists.
create or replace function public.usage_report() returns jsonb
language sql stable set search_path = '' as $$
  with d as (select (now() at time zone 'utc')::date as today),
  s as (
    select sh.employee, sh.total_tokens as tokens, (sh.started_at at time zone 'utc')::date as day, j.work_item
      from public.shifts sh
      left join public.jobs j on j.id = sh.job
     where sh.started_at >= ((select today from d) - 13)::timestamp at time zone 'utc'
  )
  select jsonb_build_object(
    'by_employee', coalesce((select jsonb_agg(x order by x.week desc, x.employee) from (
       select s.employee,
              coalesce(sum(s.tokens) filter (where s.day = d.today), 0) as today,
              coalesce(sum(s.tokens) filter (where s.day > d.today - 7), 0) as week,
              count(*) filter (where s.day > d.today - 7) as shifts
         from s cross join d
        group by s.employee) x), '[]'::jsonb),
    'by_task', coalesce((select jsonb_agg(x order by x.tokens desc, x.work_item) from (
       select s.work_item, w.title, sum(s.tokens) as tokens, count(*) as shifts
         from s cross join d
         left join public.work_items w on w.id = s.work_item
        where s.day > d.today - 7
        group by s.work_item, w.title
        order by tokens desc
        limit 15) x), '[]'::jsonb),
    'by_day', coalesce((select jsonb_agg(x order by x.day) from (
       select s.day, sum(s.tokens) as tokens, count(*) as shifts from s group by s.day) x), '[]'::jsonb));
$$;
```

(c) Directly after the line `grant execute on function public.set_paused(boolean) to authenticated;`, add:

```sql
grant execute on function public.set_boost(double precision) to authenticated;
grant execute on function public.clear_boost() to authenticated;
grant execute on function public.set_usage_cap(double precision) to authenticated;
-- usage_report runs as the caller: row-level security limits it to the owner.
grant execute on function public.usage_report() to authenticated;
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd company/harness && npx vitest run test/supabase-sql.test.ts`
Expected: every test passes, including "leaves functions made later … safe to re-run", which runs the file twice.

Then: `npm test && npm run typecheck`
Expected: the whole suite passes, with no type errors.

- [ ] **Step 5: Commit**

```bash
git add company/harness/sql/supabase.sql company/harness/test/supabase-sql.test.ts
git commit -F - <<'EOF'
Company dashboard: owner functions for boost, cap and usage

set_boost, clear_boost and set_usage_cap are the owner's only writes besides
set_paused, which now clears paused_reason. usage_report sums tokens under
row-level security. All tested on PGlite.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 2: Dashboard package, the bundle secret check, CI and headers

**Files:**
- Create: `dashboard/package.json`, `dashboard/tsconfig.json`, `dashboard/vite.config.ts`, `dashboard/index.html`, `dashboard/vercel.json`
- Create: `dashboard/scripts/check-bundle.ts`, `dashboard/test/check-bundle.test.ts`
- Create: `dashboard/src/vite-env.d.ts`, `dashboard/src/main.tsx`, `dashboard/src/styles.css`, `dashboard/src/App.tsx` (title only; Task 8 rewrites it)
- Modify: `.github/workflows/ci.yml`

**Interfaces:**
- Produces: `findSecrets(text: string): string[]` in `scripts/check-bundle.ts`; `npm test`, `npm run build` (typecheck, build, bundle check), `npm run dev`; the CSS classes used by Tasks 6–8 (listed in `styles.css`).

- [ ] **Step 1: Create the package and install**

`dashboard/package.json`:

```json
{
  "name": "quad-company-dashboard",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.18" },
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build && node scripts/check-bundle.ts",
    "preview": "vite preview",
    "test": "vitest run",
    "typecheck": "tsc --noEmit"
  }
}
```

Run:

```bash
cd dashboard
npm install --no-audit --no-fund react@^19.3.1 react-dom@^19.3.1 @supabase/supabase-js@^2.120.0 @fontsource/ibm-plex-sans@^5.3.1 @fontsource/ibm-plex-mono@^5.3.2
npm install --no-audit --no-fund -D vite@^8.4.2 @vitejs/plugin-react@^6.3.1 vitest@^5.1.2 typescript@^7.0.2 @types/react@^19.3.3 @types/react-dom@^19.3.0 @types/node@^22.20.8
```

Expected: `package.json` gains `dependencies` and `devDependencies` with those ranges, and `package-lock.json` is created. The root `.gitignore` already ignores `node_modules`, `dist` and `.env.*`.

`dashboard/tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noEmit": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "types": ["vite/client", "node"]
  },
  "include": ["src", "test", "scripts", "vite.config.ts"]
}
```

`dashboard/vite.config.ts`:

```ts
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // src/roles.ts reads company/roles/*.md at build time; the dev server may serve only that folder outside dashboard/.
  server: { fs: { allow: ['.', '../company/roles'] } },
  test: { include: ['test/**/*.test.{ts,tsx}'] },
});
```

`dashboard/index.html`:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#111827">
<title>Quad Co. control room</title>
</head>
<body>
<div id="root"></div>
<script type="module" src="/src/main.tsx"></script>
</body>
</html>
```

`dashboard/vercel.json` (`font-src data:` covers any small font file Vite inlines):

```json
{
  "headers": [
    {
      "source": "/(.*)",
      "headers": [
        { "key": "Content-Security-Policy", "value": "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self' data:; connect-src 'self' https://*.supabase.co wss://*.supabase.co; form-action 'self'" },
        { "key": "Strict-Transport-Security", "value": "max-age=63072000; includeSubDomains" },
        { "key": "X-Content-Type-Options", "value": "nosniff" },
        { "key": "Referrer-Policy", "value": "no-referrer" },
        { "key": "X-Robots-Tag", "value": "noindex" },
        { "key": "Permissions-Policy", "value": "camera=(), microphone=(), geolocation=(), payment=()" }
      ]
    }
  ]
}
```

- [ ] **Step 2: Write the failing test for the bundle check**

`dashboard/test/check-bundle.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { findSecrets } from '../scripts/check-bundle';

const jwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.c2lnbmF0dXJl`;

describe('findSecrets', () => {
  it('passes the anon key and a publishable key', () => {
    expect(findSecrets(`const k = "${jwt({ iss: 'supabase', role: 'anon' })}"; const p = "sb_publishable_abcdefghijkl";`)).toEqual([]);
  });

  it('catches a service-role key', () => {
    expect(findSecrets(`x="${jwt({ role: 'service_role' })}"`)).toEqual(['a JWT with role service_role']);
  });

  it('catches secret keys, connection strings and tokens', () => {
    expect(findSecrets('sb_secret_abcdefghijkl')).toHaveLength(1);
    expect(findSecrets('postgresql://postgres.ref:pw@aws-0.pooler.supabase.com:5432/postgres')).toHaveLength(1);
    expect(findSecrets('sk-ant-oat01-abcdefghijklmnop')).toHaveLength(1);
    expect(findSecrets('ghs_abcdefghijklmnopqrstuvwxyz')).toHaveLength(1);
    expect(findSecrets('-----BEGIN RSA PRIVATE KEY-----')).toHaveLength(1);
  });
});
```

Run: `cd dashboard && npx vitest run test/check-bundle.test.ts`
Expected: FAIL, because `../scripts/check-bundle` does not exist yet.

- [ ] **Step 3: Write the bundle check**

`dashboard/scripts/check-bundle.ts`:

```ts
/**
 * Fails the build if dist/ holds anything secret. The dashboard's repository is public and its bundle is served to
 * anyone, so the only key it may hold is the public anon (or publishable) key. Runs after `vite build`.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PATTERNS: [RegExp, string][] = [
  [/sb_secret_[A-Za-z0-9_-]{8,}/, 'a Supabase secret key (sb_secret_…)'],
  [/postgres(?:ql)?:\/\/[^\s"'`]+@/, 'a database connection string'],
  [/sk-ant-[\w-]{10,}/, 'an Anthropic key or token'],
  [/gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}/, 'a GitHub token'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
];

/** Every reason this text may not ship: a secret-shaped string, or a JWT whose role is not anon. */
export function findSecrets(text: string): string[] {
  const out = PATTERNS.filter(([re]) => re.test(text)).map(([, why]) => why);
  for (const token of text.match(/eyJ[\w-]+\.eyJ[\w-]+\.[\w-]+/g) ?? []) {
    let role: unknown;
    try { role = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')).role; } catch { continue; }
    if (role !== 'anon') out.push(`a JWT with role ${String(role)}`);
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = fileURLToPath(new URL('../dist/', import.meta.url));
  const files = (readdirSync(dist, { recursive: true }) as string[])
    .map(f => join(dist, f))
    .filter(f => statSync(f).isFile() && /\.(js|css|html|json|map|txt|svg)$/.test(f));
  const bad = files.flatMap(f => findSecrets(readFileSync(f, 'utf8')).map(why => `${f}: ${why}`));
  if (bad.length) {
    console.error(`The bundle holds secrets. Nothing may ship:\n${bad.join('\n')}`);
    process.exit(1);
  }
  console.log(`check-bundle: ${files.length} files, no secrets`);
}
```

Run: `npx vitest run test/check-bundle.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 4: Add the app shell and the styles**

`dashboard/src/vite-env.d.ts`:

```ts
/// <reference types="vite/client" />
interface ImportMetaEnv {
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
}
```

`dashboard/src/main.tsx`:

```tsx
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';

const root = createRoot(document.getElementById('root')!);
// App loads after the styles, so a missing setting (src/supabase.ts throws) shows as text instead of a blank page.
import('./App').then(
  ({ App }) => root.render(<StrictMode><App /></StrictMode>),
  (e: unknown) => root.render(<p className="fatal">{e instanceof Error ? e.message : String(e)}</p>),
);
```

`dashboard/src/App.tsx` (title only; Task 8 replaces the whole file):

```tsx
export function App() {
  return <main className="center"><h1>Quad Co. control room</h1></main>;
}
```

`dashboard/src/styles.css` (board B's palette and type; every class later tasks use):

```css
:root {
  --bg: #F7F8FA; --card: #FFFFFF; --line: #DCE0E6; --line-soft: #EDF0F3; --head: #111827;
  --ink: #111827; --ink-2: #374151; --muted: #4B5563; --faint: #6B7280; --link: #1D4ED8; --col: #EEF1F5; --bar: #3B82F6;
  --ok-fg: #065F46; --ok-bg: #D1FAE5; --warn-fg: #92400E; --warn-bg: #FEF3C7;
  --bad-fg: #991B1B; --bad-bg: #FEE2E2; --off-fg: #374151; --off-bg: #F3F4F6;
  --sans: 'IBM Plex Sans', system-ui, sans-serif; --mono: 'IBM Plex Mono', ui-monospace, monospace;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font-family: var(--sans); }
h2 { margin: 0; font-size: 16px; font-weight: 600; }
h3 { margin: 8px 0 0; font-size: 14px; font-weight: 600; }
button { min-height: 44px; padding: 0 16px; border-radius: 8px; font: 500 13px var(--sans); cursor: pointer; }
button:disabled { opacity: 0.6; cursor: default; }
select, input { min-height: 44px; padding: 0 10px; border: 1px solid var(--line); border-radius: 8px; background: var(--card); font: 14px var(--sans); color: var(--ink); }
.primary { background: var(--ink); color: #F9FAFB; border: 1px solid var(--ink); }
.plain { background: var(--card); color: var(--ink); border: 1px solid var(--line); }
.ghost { background: transparent; color: #F9FAFB; border: 1px solid #4B5563; }
.linkish { min-height: 0; padding: 10px 0; margin: -10px 0; border: none; background: none; color: var(--link); font: 500 13px var(--sans); text-align: left; text-decoration: underline; text-underline-offset: 2px; }

.top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 28px; background: var(--head); color: #F9FAFB; }
.top h1 { margin: 0; font-size: 18px; font-weight: 600; }
.top .error { color: #FCA5A5; }
.brand { display: flex; align-items: center; gap: 12px; }
.dot { width: 10px; height: 10px; border-radius: 50%; background: #34D399; }
.dot.paused { background: #F87171; }
.top-right { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.clock { font-family: var(--mono); font-size: 12px; color: #D1D5DB; }

.page { max-width: 1440px; margin: 0 auto; padding: 20px 28px 40px; display: flex; flex-direction: column; gap: 20px; }
section { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
.sub { display: block; font-size: 12px; font-weight: 400; color: var(--faint); margin: 0; }
.error { color: var(--bad-fg); font-size: 13px; }
.fatal { padding: 24px; font-family: var(--sans); color: var(--bad-fg); }
.split { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; }
.banner { margin: 0; border-radius: 10px; padding: 12px 16px; font-size: 14px; line-height: 1.4; }
.banner.bad { background: var(--bad-bg); color: var(--bad-fg); }
.banner.warn { background: var(--warn-bg); color: var(--warn-fg); }

.kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 12px; }
.kpi { display: flex; flex-direction: column; gap: 4px; }
.kpi .label { font-size: 12px; color: var(--muted); }
.kpi .value { font-size: 26px; font-weight: 600; font-family: var(--mono); }
.kpi .note { font-size: 12px; color: var(--faint); }

.scroll { overflow-x: auto; }
.t { width: 100%; border-collapse: separate; border-spacing: 0; overflow: clip; border: 1px solid var(--line); border-radius: 10px; background: var(--card); font-size: 13px; }
.t caption { text-align: left; font-size: 14px; font-weight: 600; padding: 0 0 8px; }
.t th, .t td { padding: 9px 12px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line-soft); }
.t thead th { background: #F1F3F6; font-weight: 500; color: var(--muted); font-size: 12px; }
.t tbody th { font-weight: 500; }
.t tbody tr:last-child > * { border-bottom: none; }
.t.people { min-width: 760px; }
.num { font-family: var(--mono); white-space: nowrap; }
.chip { display: inline-block; border-radius: 4px; padding: 2px 8px; font-size: 12px; font-weight: 500; white-space: nowrap; }
.chip.working, .chip.passed { color: var(--ok-fg); background: var(--ok-bg); }
.chip.waiting, .chip.queued, .chip.running { color: var(--warn-fg); background: var(--warn-bg); }
.chip.blocked { color: var(--bad-fg); background: var(--bad-bg); }
.chip.off { color: var(--off-fg); background: var(--off-bg); }

.row2 { display: flex; flex-wrap: wrap; gap: 20px; }
.row2 > .narrow { flex: 1 1 380px; }
.row2 > .wide { flex: 2 1 560px; }
.row3 { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px; align-items: start; }
.gate { display: flex; justify-content: space-between; gap: 12px; padding: 8px 0; border-bottom: 1px solid var(--line-soft); font-size: 14px; }
.gate:last-child { border-bottom: none; }
.gate .chip { flex: none; align-self: center; }
.board { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; }
.col { background: var(--col); border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.col-name { margin: 0; font-size: 12px; font-weight: 500; color: var(--ink-2); }
.idea { background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: 8px 10px; font-size: 13px; line-height: 1.35; }

.limits { display: flex; flex-direction: column; gap: 12px; }
.limits p { margin: 0; font-size: 14px; }
.window { display: grid; grid-template-columns: minmax(110px, 160px) 1fr minmax(130px, auto); gap: 12px; align-items: center; font-size: 13px; }
.meter { position: relative; height: 10px; border-radius: 5px; background: var(--off-bg); }
.meter .fill { display: block; height: 100%; border-radius: 5px; background: var(--bar); }
.meter .cap-mark { position: absolute; top: -4px; bottom: -4px; width: 2px; background: var(--ink); }
.controls { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
.control { display: flex; flex-direction: column; gap: 6px; font-size: 13px; color: var(--muted); }
.barcell { display: flex; align-items: center; gap: 8px; }
.track { flex: 1; min-width: 60px; }
.bar { display: block; height: 8px; min-width: 2px; border-radius: 4px; background: var(--bar); }

.timeline ol { list-style: none; margin: 0; padding: 0; max-height: 480px; overflow-y: auto; }
.shift-mark { padding: 10px 0 4px; font-size: 12px; font-weight: 500; color: var(--muted); }
.ev { display: grid; grid-template-columns: 72px 52px 1fr; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--line-soft); font-size: 13px; overflow-wrap: anywhere; }
.ev time { font-family: var(--mono); color: var(--faint); }
.ev .kind { font-family: var(--mono); font-size: 12px; color: var(--faint); }
.ev .kind.deny { color: var(--bad-fg); }

.center { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
.signin { width: 100%; max-width: 380px; display: flex; flex-direction: column; gap: 12px; }
.signin h1 { margin: 0; font-size: 20px; }

@media (max-width: 640px) {
  .top, .page { padding-left: 14px; padding-right: 14px; }
  .hide-sm { display: none; }
  .t.people { min-width: 0; }
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpi .value { font-size: 22px; }
  .window { grid-template-columns: 1fr auto; }
  .window .meter { order: 3; grid-column: 1 / -1; }
  .ev { grid-template-columns: 64px 1fr; }
  .ev .kind { display: none; }
}
```

- [ ] **Step 5: Build and check the bundle**

Run: `cd dashboard && npm test && npm run build`
Expected: tests pass. `tsc` prints nothing. Vite writes `dist/index.html` and `dist/assets/*`, and the last line is `check-bundle: <n> files, no secrets`.

- [ ] **Step 6: Run the dashboard in CI**

In `.github/workflows/ci.yml`, replace:

```yaml
          cache-dependency-path: |
            package-lock.json
            company/harness/package-lock.json
```

with:

```yaml
          cache-dependency-path: |
            package-lock.json
            company/harness/package-lock.json
            dashboard/package-lock.json
```

Then append this step after "Test the company engine", at the same indentation:

```yaml
      - name: Test and build the dashboard
        working-directory: dashboard
        run: npm ci && npm test && npm run build
```

Run: `cd company/harness && npx vitest run test/workflows.test.ts`
Expected: PASS. The workflow tests still find "Test the company engine".

- [ ] **Step 7: Commit**

```bash
git add dashboard/package.json dashboard/package-lock.json dashboard/tsconfig.json dashboard/vite.config.ts dashboard/index.html dashboard/vercel.json dashboard/scripts/check-bundle.ts dashboard/test/check-bundle.test.ts dashboard/src/vite-env.d.ts dashboard/src/main.tsx dashboard/src/App.tsx dashboard/src/styles.css .github/workflows/ci.yml
git commit -F - <<'EOF'
Company dashboard: package, styles, bundle secret check and CI

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 3: Usage rules, formats and row types

The dashboard must read the cap and the live windows exactly as the governor does. It can't import `governor.ts`, whose type imports need the Agent SDK. So `usage.ts` restates the rules for the API's string-time rows, and a harness test checks the two agree on every rule.

**Files:**
- Create: `dashboard/src/usage.ts`, `dashboard/src/format.ts`, `dashboard/src/types.ts`
- Test: `dashboard/test/usage.test.ts`, `dashboard/test/format.test.ts`, `company/harness/test/dashboard-usage.test.ts`

**Interfaces:**
- Produces:
  - `usage.ts`: `UsageRow`, `CapSettings`, `LiveWindow { type; status; util: number | null; until: Date }`, `normUtil`, `boostActive(s, now)`, `effectiveCap(s, now)`, `liveWindows(now, s, usage)` (sorted by type), `maxUtilization(now, s, usage)`
  - `format.ts`: `when(d, tz?)` → `"Thu 17 Dec, 6:00 pm"`, `clock(d, tz?)` → `"1:56 pm"`, `day(iso)` → `"Wed 9 Dec"`, `pct(f)` → `"31%"`, `tokens(n)` → `"950" | "310k" | "1.2M"`, `elapsed(fromIso | null, now)` → `"1:20" | "–"`
  - `types.ts`: `State`, `Stage`, `Settings`, `Employee`, `WorkItem`, `Finding`, `Review`, `Job`, `Decision`, `EventRow`, `UsageReport`, `Snapshot`, `RoleInfo`, `RoleMap`; re-exports `UsageRow`

- [ ] **Step 1: Write the failing tests**

`dashboard/test/format.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { when, clock, day, pct, tokens, elapsed } from '../src/format';

describe('format', () => {
  it('writes times plainly, in the zone given', () => {
    expect(when(new Date('2026-12-17T18:00:00Z'), 'UTC')).toBe('Thu 17 Dec, 6:00 pm');
    expect(when('2026-12-10T09:05:00Z', 'UTC')).toBe('Thu 10 Dec, 9:05 am');
    expect(clock('2026-12-10T13:56:00Z', 'UTC')).toBe('1:56 pm');
    expect(day('2026-12-09')).toBe('Wed 9 Dec');
  });

  it('writes numbers short', () => {
    expect(pct(0.31)).toBe('31%');
    expect(tokens(950)).toBe('950');
    expect(tokens(310_000)).toBe('310k');
    expect(tokens(1_240_000)).toBe('1.2M');
    expect(tokens(2_000_000)).toBe('2M');
  });

  it('writes how long a shift has run', () => {
    expect(elapsed('2026-12-10T12:36:00Z', new Date('2026-12-10T13:56:30Z'))).toBe('1:20');
    expect(elapsed(null, new Date())).toBe('–');
  });
});
```

`dashboard/test/usage.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { effectiveCap, liveWindows, maxUtilization, type CapSettings, type UsageRow } from '../src/usage';

const now = new Date('2026-12-10T12:00:00Z');
const S: CapSettings = { usage_cap: 0.5, boost_cap: null, boost_until: null, auth_mode: 'subscription', auth_retry_at: null };

describe('usage', () => {
  it('uses the boost only while it lasts', () => {
    expect(effectiveCap({ ...S, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' }, now)).toBe(0.75);
    expect(effectiveCap({ ...S, boost_cap: 0.75, boost_until: '2026-12-10T11:00:00Z' }, now)).toBe(0.5);
  });

  it('keeps only live windows, in a stable order, reading percents as fractions', () => {
    const rows: UsageRow[] = [
      { window_type: 'seven_day', status: 'allowed', utilization: 0.31, resets_at: '2026-12-17T18:00:00Z', updated_at: '2026-12-10T11:59:00Z' },
      { window_type: 'five_hour', status: 'allowed', utilization: 62, resets_at: '2026-12-10T14:00:00Z', updated_at: '2026-12-10T11:59:00Z' },
      { window_type: 'seven_day_opus', status: 'allowed', utilization: 0.9, resets_at: '2026-12-10T11:00:00Z', updated_at: '2026-12-10T10:00:00Z' },
    ];
    expect(liveWindows(now, S, rows).map(w => [w.type, w.util])).toEqual([['five_hour', 0.62], ['seven_day', 0.31]]);
    expect(maxUtilization(now, S, rows)).toBe(0.62);
  });
});
```

`company/harness/test/dashboard-usage.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { effectiveCap as engineCap, maxUtilization as engineMax, type UsageRow } from '../src/governor.js';
import type { Settings } from '../src/types.js';
import { effectiveCap, maxUtilization } from '../../../dashboard/src/usage.js';

/** The dashboard restates the governor's usage rules for API rows (ISO strings). This keeps the two in step. */
const now = new Date('2026-12-10T12:00:00Z');
const at = (h: number) => new Date(now.getTime() + h * 3_600_000);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const base: Settings = { paused: false, usage_cap: 0.5, max_concurrent: 6, daily_token_budget: 1, fable_daily_tokens: 1,
  auth_mode: 'subscription', auth_retry_at: null, boost_cap: null, boost_until: null, shift_util_estimate: 0.05 };
const row = (type: string, util: number | null, resets: Date | null, updated = now): UsageRow =>
  ({ window_type: type, status: 'allowed', utilization: util, resets_at: resets, updated_at: updated });
const asJson = (s: Settings) => ({ usage_cap: s.usage_cap, boost_cap: s.boost_cap, boost_until: iso(s.boost_until),
  auth_mode: s.auth_mode, auth_retry_at: iso(s.auth_retry_at) });
const rowsJson = (u: UsageRow[]) => u.map(r => ({ ...r, resets_at: iso(r.resets_at), updated_at: r.updated_at.toISOString() }));

const cases: [string, Partial<Settings>, UsageRow[]][] = [
  ['no usage yet', {}, []],
  ['a live week and a five-hour window given in percent', {}, [row('seven_day', 0.31, at(100)), row('five_hour', 62, at(2))]],
  ['a window past its reset', {}, [row('five_hour', 0.9, at(-1))]],
  ['a row with no reset, over an hour old', {}, [row('five_hour', 0.7, null, at(-2))]],
  ['a fresh row with no reset', {}, [row('five_hour', 0.7, null, at(-0.5))]],
  ['credits mode, while it lasts', { auth_mode: 'credits', auth_retry_at: at(3) }, [row('seven_day', 0.8, at(50))]],
  ['an active boost', { boost_cap: 0.75, boost_until: at(24) }, []],
  ['an expired boost', { boost_cap: 0.75, boost_until: at(-1) }, []],
];

describe('the dashboard reads usage as the governor does', () => {
  it.each(cases)('%s', (_name, over, usage) => {
    const s = { ...base, ...over };
    expect(effectiveCap(asJson(s), now)).toBe(engineCap(s, now));
    expect(maxUtilization(now, asJson(s), rowsJson(usage))).toBe(engineMax(now, s, usage));
  });
});
```

Run: `cd dashboard && npx vitest run test/format.test.ts test/usage.test.ts`
Expected: FAIL, because `../src/format` and `../src/usage` do not exist.

- [ ] **Step 2: Write `usage.ts`, `format.ts` and `types.ts`**

`dashboard/src/usage.ts` (no imports, so the harness can type-check and run it too):

```ts
/**
 * The governor's usage rules (company/harness/src/governor.ts: effectiveCap, current, maxUtilization), for rows as the
 * notebook's API returns them, with times as ISO strings. company/harness/test/dashboard-usage.test.ts checks they agree.
 */
export interface UsageRow { window_type: string; status: string; utilization: number | null; resets_at: string | null; updated_at: string }
export interface CapSettings {
  usage_cap: number; boost_cap: number | null; boost_until: string | null;
  auth_mode: 'subscription' | 'credits'; auth_retry_at: string | null;
}
export interface LiveWindow { type: string; status: string; util: number | null; until: Date }

const HOUR = 3_600_000;
const ms = (s: string | null) => (s == null ? null : Date.parse(s));

export const normUtil = (u: number | null) => (u == null ? null : u > 1 ? u / 100 : u);
export const boostActive = (s: CapSettings, now: Date) =>
  s.boost_cap != null && s.boost_until != null && ms(s.boost_until)! > now.getTime();
export const effectiveCap = (s: CapSettings, now: Date): number => (boostActive(s, now) ? s.boost_cap! : s.usage_cap);

/** Windows that still apply: not past their reset and, with no reset, under an hour old. None while credits mode lasts. */
export function liveWindows(now: Date, s: CapSettings, usage: UsageRow[]): LiveWindow[] {
  const t = now.getTime();
  if (s.auth_mode === 'credits' && s.auth_retry_at != null && ms(s.auth_retry_at)! > t) return [];
  return usage.flatMap(u => {
    const reset = ms(u.resets_at);
    if (reset != null && reset <= t) return [];
    const stale = ms(u.updated_at)! + HOUR;
    if (reset == null && stale <= t) return [];
    return [{ type: u.window_type, status: u.status, util: normUtil(u.utilization), until: new Date(reset ?? stale) }];
  }).sort((a, b) => a.type.localeCompare(b.type));
}

/** The highest known utilization of any live window (0 when none is known): what the gate compares with the cap. */
export const maxUtilization = (now: Date, s: CapSettings, usage: UsageRow[]) =>
  liveWindows(now, s, usage).reduce((m, w) => Math.max(m, w.util ?? 0), 0);
```

`dashboard/src/format.ts`:

```ts
/** Display formats. Times use the viewer's time zone unless one is given (tests pass 'UTC'). */
const parts = (d: Date, o: Intl.DateTimeFormatOptions, timeZone?: string) =>
  Object.fromEntries(new Intl.DateTimeFormat('en-US', { ...o, timeZone }).formatToParts(d).map(p => [p.type, p.value])) as Record<string, string>;

/** "Thu 17 Dec, 6:00 pm" */
export function when(d: Date | string, timeZone?: string): string {
  const p = parts(new Date(d), { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }, timeZone);
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} ${p.dayPeriod.toLowerCase()}`;
}

/** "1:56 pm" */
export function clock(d: Date | string, timeZone?: string): string {
  const p = parts(new Date(d), { hour: 'numeric', minute: '2-digit', hour12: true }, timeZone);
  return `${p.hour}:${p.minute} ${p.dayPeriod.toLowerCase()}`;
}

/** A UTC day from the usage report: "2026-12-09" → "Wed 9 Dec". */
export function day(iso: string): string {
  const p = parts(new Date(`${iso}T12:00:00Z`), { weekday: 'short', day: 'numeric', month: 'short' }, 'UTC');
  return `${p.weekday} ${p.day} ${p.month}`;
}

export const pct = (f: number) => `${Math.round(f * 100)}%`;

/** 950 → "950", 310000 → "310k", 1240000 → "1.2M" */
export function tokens(n: number): string {
  if (n >= 999_500) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
}

/** How long since an ISO start, "1:20"; "–" without one. */
export function elapsed(from: string | null, now: Date): string {
  if (!from) return '–';
  const m = Math.max(0, Math.floor((now.getTime() - Date.parse(from)) / 60_000));
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
}
```

`dashboard/src/types.ts`:

```ts
import type { CapSettings, UsageRow } from './usage';

export type { UsageRow };
export type State = 'working' | 'waiting' | 'queued' | 'off';
export type Stage = 'debate' | 'decided' | 'plan' | 'design' | 'build' | 'checks' | 'released' | 'rejected' | 'parked' | 'broken';

/** Rows as the notebook's API returns them (company/harness/sql/schema.sql). Times are ISO strings. */
export interface Settings extends CapSettings {
  paused: boolean; paused_reason: string | null;
  releases_paused: boolean; releases_paused_reason: string | null;
  max_concurrent: number;
}
export interface Employee { id: string; role: string; state: State; work_item: number | null; status_line: string; shift_started: string | null }
export interface WorkItem {
  id: number; kind: 'idea' | 'bug' | 'change'; title: string; stage: Stage; author: string; owner: string | null;
  size: 'small' | 'medium' | 'large' | null; pr: number | null; created_at: string; updated_at: string;
}
export interface Finding { where: string; why: string; fix: string; ruling?: 'upheld' | 'narrowed' | 'refuted' }
export interface Review {
  id: number; work_item: number; check_name: string; reviewer: string; verdict: 'pass' | 'block';
  findings: Finding[]; commit_sha: string; created_at: string;
}
export interface Job {
  id: number; role: string; employee: string | null; work_item: number | null; kind: string;
  state: 'queued' | 'running' | 'done' | 'failed'; created_at: string; started_at: string | null;
}
export interface Decision { id: number; work_item: number | null; decided_by: string; what: string; why: string; created_at: string }
export interface EventRow { id: number; shift: number; at: string; kind: string; tool: string | null; target: string | null; text: string | null }
/** public.usage_report(): weighted tokens, UTC days. */
export interface UsageReport {
  by_employee: { employee: string; today: number; week: number; shifts: number }[];
  by_task: { work_item: number | null; title: string | null; tokens: number; shifts: number }[];
  by_day: { day: string; tokens: number; shifts: number }[];
}
export interface Snapshot {
  settings: Settings; employees: Employee[]; usage: UsageRow[]; items: WorkItem[];
  reviews: Review[]; jobs: Job[]; decisions: Decision[]; report: UsageReport;
}
export interface RoleInfo { title: string; team: string; model: string }
export type RoleMap = Map<string, RoleInfo>;
```

- [ ] **Step 3: Run the tests**

Run: `cd dashboard && npx vitest run && npx tsc --noEmit`
Expected: PASS, with no type errors.

Run: `cd company/harness && npx vitest run test/dashboard-usage.test.ts && npm run typecheck`
Expected: 8 cases pass, with no type errors.

- [ ] **Step 4: Commit**

```bash
git add dashboard/src/usage.ts dashboard/src/format.ts dashboard/src/types.ts dashboard/test/usage.test.ts dashboard/test/format.test.ts company/harness/test/dashboard-usage.test.ts
git commit -F - <<'EOF'
Company dashboard: usage rules (checked against the governor), formats, row types

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 4: Role names and what the page shows

The `employees` table has no title, team or model; spec §6 lists a model, but the schema doesn't have one. The role files in `company/roles/` do, and they are in this repository. So the dashboard reads their frontmatter when it builds. A role change lands on `main` and redeploys the dashboard with it.

**Files:**
- Create: `dashboard/src/roles.ts`, `dashboard/src/derive.ts`, `dashboard/test/fixture.ts`
- Test: `dashboard/test/roles.test.ts`, `dashboard/test/derive.test.ts`

**Interfaces:**
- Consumes: `types.ts`, `usage.ts` (`boostActive`, `effectiveCap`, `liveWindows`), `format.ts` (`elapsed`, `pct`, `tokens`)
- Produces:
  - `roles.ts`: `parseRoleFront(text): { id; title; team; model } | null`, `ROLES: RoleMap`
  - `derive.ts`: `sentence(s)`, `roleOf(employee)`, `displayName(employee, role, roles)`, `nameOf(id, snap, roles)`, `everyone(snap, roles, now): PersonRow[]`, `headline(snap, roles, now): Kpi[]`, `ideaColumns(items, now): Column[]`, `checksFor(item, reviews, jobs): CheckRow[]`, `CHECK_STATE_LABEL`, `eventText(e)`, `windowLabel(type)`. Types `PersonRow { id, name, team, model, state, stateLabel, doing, item: string | null, shiftFor, tokensToday }`, `Kpi { label, value, note }`, `Column { name, cards: { id, title, note }[], more }`, `CheckState = 'passed' | 'blocked' | 'running' | 'waiting'`, `CheckRow { check, label, by, state }`
  - `test/fixture.ts`: `NOW`, `ROLES`, `SNAP`, `EVENTS` (used by Tasks 5–7 and the preview page)

- [ ] **Step 1: Write the fixture**

`dashboard/test/fixture.ts` (board B's story as notebook rows):

```ts
import type { EventRow, RoleMap, Snapshot, WorkItem } from '../src/types';

export const NOW = new Date('2026-12-10T13:56:00Z');

export const ROLES: RoleMap = new Map([
  ['ceo', { title: 'CEO', team: 'leadership', model: 'opus' }],
  ['chief-of-staff', { title: 'Chief of staff', team: 'leadership', model: 'opus' }],
  ['product-manager', { title: 'Product manager', team: 'product', model: 'opus' }],
  ['engineer', { title: 'Engineer', team: 'engineering', model: 'opus' }],
  ['code-reviewer', { title: 'Code reviewer', team: 'review-board', model: 'opus' }],
  ['security-reviewer', { title: 'Security reviewer', team: 'review-board', model: 'fable' }],
  ['qa-tester', { title: 'QA tester', team: 'quality', model: 'sonnet' }],
  ['design-critic', { title: 'Design critic', team: 'design', model: 'opus' }],
]);

const item = (id: number, title: string, stage: WorkItem['stage'], updated: string, extra: Partial<WorkItem> = {}): WorkItem =>
  ({ id, kind: 'idea', title, stage, author: 'ceo', owner: null, size: null, pr: null, created_at: '2026-12-01T09:00:00Z', updated_at: updated, ...extra });

export const SNAP: Snapshot = {
  settings: {
    paused: false, paused_reason: null, releases_paused: false, releases_paused_reason: null,
    usage_cap: 0.5, boost_cap: null, boost_until: null, auth_mode: 'subscription', auth_retry_at: null, max_concurrent: 6,
  },
  employees: [
    { id: 'ceo', role: 'ceo', state: 'working', work_item: null, status_line: 'Choosing next week’s priorities', shift_started: '2026-12-10T13:14:00Z' },
    { id: 'chief-of-staff', role: 'chief-of-staff', state: 'off', work_item: null, status_line: '', shift_started: null },
    { id: 'product-manager', role: 'product-manager', state: 'working', work_item: 14, status_line: 'Writing the plan for essay reminders', shift_started: '2026-12-10T13:38:00Z' },
    { id: 'engineer-1', role: 'engineer', state: 'working', work_item: 15, status_line: 'Editing the essay page', shift_started: '2026-12-10T13:44:00Z' },
    { id: 'engineer-2', role: 'engineer', state: 'working', work_item: 16, status_line: 'Building Quad to check the change works', shift_started: '2026-12-10T12:36:00Z' },
    { id: 'code-reviewer', role: 'code-reviewer', state: 'working', work_item: 12, status_line: 'Reviewing change #12: counselor invites', shift_started: '2026-12-10T13:47:00Z' },
    { id: 'security-reviewer', role: 'security-reviewer', state: 'queued', work_item: 12, status_line: '', shift_started: null },
    { id: 'qa-tester', role: 'qa-tester', state: 'off', work_item: null, status_line: '', shift_started: null },
  ],
  usage: [
    { window_type: 'seven_day', status: 'allowed', utilization: 0.31, resets_at: '2026-12-17T18:00:00Z', updated_at: '2026-12-10T13:50:00Z' },
    { window_type: 'five_hour', status: 'allowed', utilization: 0.12, resets_at: '2026-12-10T16:00:00Z', updated_at: '2026-12-10T13:50:00Z' },
  ],
  items: [
    item(10, 'Dark mode', 'debate', '2026-12-10T11:00:00Z'),
    item(11, 'Parent view', 'debate', '2026-12-10T10:00:00Z'),
    item(13, 'Weekly summary for counselors', 'decided', '2026-12-10T13:00:00Z'),
    item(14, 'Essay deadline reminders', 'plan', '2026-12-10T12:00:00Z'),
    item(15, 'Essay page on phones', 'build', '2026-12-10T13:44:00Z', { kind: 'change', owner: 'engineer-1' }),
    item(16, 'Faster school search', 'build', '2026-12-10T12:36:00Z', { kind: 'change', owner: 'engineer-2' }),
    item(12, 'Counselor invites', 'checks', '2026-12-10T13:30:00Z', { kind: 'change', owner: 'engineer-2', pr: 31 }),
    item(8, 'Clearer sign-in email', 'released', '2026-12-09T15:00:00Z', { kind: 'bug' }),
    item(9, 'School list fix', 'released', '2026-12-08T15:00:00Z', { kind: 'bug' }),
    item(7, 'Old idea', 'rejected', '2026-12-07T15:00:00Z'),
    item(5, 'Ancient release', 'released', '2026-11-20T15:00:00Z', { kind: 'change' }),
  ],
  reviews: [
    { id: 1, work_item: 12, check_name: 'code-review', reviewer: 'code-reviewer', verdict: 'block',
      findings: [{ where: 'src/lib/invites.ts:40', why: 'No rate limit on invites', fix: 'Add one' }], commit_sha: 'a1', created_at: '2026-12-10T12:00:00Z' },
    { id: 2, work_item: 12, check_name: 'tests', reviewer: 'qa-tester', verdict: 'pass', findings: [], commit_sha: 'a1', created_at: '2026-12-10T12:10:00Z' },
    { id: 3, work_item: 12, check_name: 'design', reviewer: 'design-critic', verdict: 'block',
      findings: [{ where: 'Invite dialog', why: 'Too small', fix: 'Bigger', ruling: 'refuted' }], commit_sha: 'a1', created_at: '2026-12-10T12:20:00Z' },
  ],
  jobs: [
    { id: 40, role: 'code-reviewer', employee: 'code-reviewer', work_item: 12, kind: 'check:code-review', state: 'running', created_at: '2026-12-10T13:40:00Z', started_at: '2026-12-10T13:47:00Z' },
    { id: 41, role: 'security-reviewer', employee: 'security-reviewer', work_item: 12, kind: 'check:security', state: 'queued', created_at: '2026-12-10T13:40:00Z', started_at: null },
    { id: 42, role: 'engineer', employee: 'engineer-1', work_item: 15, kind: 'build', state: 'running', created_at: '2026-12-10T13:40:00Z', started_at: '2026-12-10T13:44:00Z' },
  ],
  decisions: [
    { id: 3, work_item: 13, decided_by: 'ceo', what: 'Build the weekly summary for counselors', why: 'Counselors asked for it in three interviews.', created_at: '2026-12-10T13:00:00Z' },
    { id: 2, work_item: 7, decided_by: 'ceo', what: 'Drop the old idea', why: 'Nobody asked for it.', created_at: '2026-12-09T10:00:00Z' },
  ],
  report: {
    by_employee: [
      { employee: 'engineer-2', today: 530_000, week: 2_100_000, shifts: 9 },
      { employee: 'engineer-1', today: 410_000, week: 1_500_000, shifts: 7 },
      { employee: 'ceo', today: 300_000, week: 900_000, shifts: 4 },
    ],
    by_task: [
      { work_item: 16, title: 'Faster school search', tokens: 1_200_000, shifts: 6 },
      { work_item: null, title: null, tokens: 400_000, shifts: 5 },
    ],
    by_day: [
      { day: '2026-12-09', tokens: 1_800_000, shifts: 20 },
      { day: '2026-12-10', tokens: 1_240_000, shifts: 11 },
    ],
  },
};

/** Newest first, as loadTimeline returns them. */
export const EVENTS: EventRow[] = [
  { id: 103, shift: 77, at: '2026-12-10T13:55:00Z', kind: 'tool', tool: 'Edit', target: 'src/app/EssayPage.tsx', text: null },
  { id: 102, shift: 77, at: '2026-12-10T13:50:00Z', kind: 'say', tool: null, target: null, text: 'The essay page needs a narrower column on phones.' },
  { id: 101, shift: 77, at: '2026-12-10T13:45:00Z', kind: 'deny', tool: 'Bash', target: 'printenv', text: 'Reading the environment is not allowed.' },
  { id: 90, shift: 70, at: '2026-12-10T09:00:00Z', kind: 'end', tool: null, target: null, text: 'success' },
];
```

- [ ] **Step 2: Write the failing tests**

`dashboard/test/roles.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { parseRoleFront, ROLES } from '../src/roles';

describe('roles', () => {
  it('reads the fields the dashboard shows from a role file', () => {
    const text = '---\nid: qa-tester\ntitle: "QA tester"\nteam: quality\nmodel: sonnet\nmax_turns: 30\nroutines:\n  - name: sweep\n    every: daily 09:00\n---\nYou test.';
    expect(parseRoleFront(text)).toEqual({ id: 'qa-tester', title: 'QA tester', team: 'quality', model: 'sonnet' });
    expect(parseRoleFront('no frontmatter')).toBeNull();
  });

  it('holds every role file in company/roles, read at build time', () => {
    const files = readdirSync(new URL('../../company/roles/', import.meta.url)).filter(f => f.endsWith('.md'));
    expect(files.length).toBeGreaterThan(0);
    expect(ROLES.size).toBe(files.length);
  });
});
```

`dashboard/test/derive.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { checksFor, displayName, eventText, everyone, headline, ideaColumns, windowLabel } from '../src/derive';
import { EVENTS, NOW, ROLES, SNAP } from './fixture';

describe('derive', () => {
  it('names employees by role title and number', () => {
    expect(displayName('engineer-1', 'engineer', ROLES)).toBe('Engineer 1');
    expect(displayName('chief-of-staff', 'chief-of-staff', ROLES)).toBe('Chief of staff');
    expect(displayName('user-tester', 'user-tester', ROLES)).toBe('User tester');
  });

  it('builds the headline numbers', () => {
    expect(headline(SNAP, ROLES, NOW)).toEqual([
      { label: 'Working now', value: '5 / 8', note: '1 waiting, 2 off shift' },
      { label: 'Plan used this week', value: '31%', note: 'New shifts stop at 50%' },
      { label: 'Tokens today', value: '1.2M', note: 'Most: Engineer 2' },
      { label: 'Ideas being debated', value: '2', note: '1 decision today' },
      { label: 'Changes in review', value: '1', note: '#12' },
      { label: 'Shipped this week', value: '2', note: 'None broken' },
    ]);
    const boosted = { ...SNAP, settings: { ...SNAP.settings, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' } };
    expect(headline(boosted, ROLES, NOW)[1].note).toBe('New shifts stop at 75% (boosted)');
  });

  it('lists everyone, working first', () => {
    const rows = everyone(SNAP, ROLES, NOW);
    expect(rows.map(r => r.name)).toEqual(['CEO', 'Code reviewer', 'Engineer 1', 'Engineer 2', 'Product manager', 'Security reviewer', 'Chief of staff', 'QA tester']);
    expect(rows.find(r => r.id === 'engineer-2')).toEqual({
      id: 'engineer-2', name: 'Engineer 2', team: 'Engineering', model: 'Opus', state: 'working', stateLabel: 'Working',
      doing: 'Building Quad to check the change works', item: '#16 Faster school search', shiftFor: '1:20', tokensToday: 530_000,
    });
    expect(rows.find(r => r.id === 'security-reviewer')).toMatchObject({ stateLabel: 'Queued', doing: 'Starting soon', item: '#12 Counselor invites', shiftFor: '–', tokensToday: 0 });
    expect(rows.find(r => r.id === 'chief-of-staff')).toMatchObject({ stateLabel: 'Off shift', doing: '', item: null, team: 'Leadership' });
  });

  it('sorts work onto the idea board, with shipped work from the last 7 days only', () => {
    const cols = ideaColumns(SNAP.items, NOW);
    expect(cols.map(c => [c.name, c.cards.map(x => x.title)])).toEqual([
      ['Debating', ['Dark mode', 'Parent view']],
      ['Approved', ['Weekly summary for counselors', 'Essay deadline reminders']],
      ['Building', ['Essay page on phones', 'Faster school search']],
      ['In review', ['Counselor invites']],
      ['Shipped', ['Clearer sign-in email', 'School list fix']],
    ]);
    expect(cols[1].cards.map(x => x.note)).toEqual(['#13 · Approved', '#14 · Planning']);
    expect(cols[4].cards[0].note).toBe('#8 · Bug');
    expect(cols.every(c => c.more === 0)).toBe(true);
  });

  it('shows each check of a change in review', () => {
    expect(checksFor(12, SNAP.reviews, SNAP.jobs)).toEqual([
      { check: 'design', label: 'Design', by: 'design-critic', state: 'passed' },
      { check: 'code-review', label: 'Code review', by: 'code-reviewer', state: 'running' },
      { check: 'security', label: 'Security', by: 'security-reviewer', state: 'waiting' },
      { check: 'tests', label: 'Tests', by: 'qa-tester', state: 'passed' },
    ]);
    expect(checksFor(12, SNAP.reviews, []).map(c => [c.check, c.state])).toEqual([['design', 'passed'], ['code-review', 'blocked'], ['tests', 'passed']]);
  });

  it('writes timeline events plainly', () => {
    expect(EVENTS.map(eventText)).toEqual([
      'Edit src/app/EssayPage.tsx',
      'The essay page needs a narrower column on phones.',
      'Blocked: Bash printenv — Reading the environment is not allowed.',
      'Shift ended (success)',
    ]);
  });

  it('names usage windows', () => {
    expect(['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_overage_included'].map(windowLabel))
      .toEqual(['5-hour window', 'This week', 'This week, Opus', 'Seven day overage included']);
  });
});
```

Run: `cd dashboard && npx vitest run test/roles.test.ts test/derive.test.ts`
Expected: FAIL, because `../src/roles` and `../src/derive` do not exist.

- [ ] **Step 3: Write `roles.ts` and `derive.ts`**

`dashboard/src/roles.ts`:

```ts
import type { RoleInfo, RoleMap } from './types';

/** The fields the dashboard shows, from a role file's frontmatter (company/roles/<id>.md). */
export function parseRoleFront(text: string): ({ id: string } & RoleInfo) | null {
  const m = /^---\n([\s\S]*?)\n---/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) return null;
  const f: Record<string, string> = {};
  for (const line of m[1].split('\n')) {
    const kv = /^(\w+):\s*(.*?)\s*$/.exec(line);
    if (kv) f[kv[1]] = kv[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return f.id ? { id: f.id, title: f.title ?? f.id, team: f.team ?? '', model: f.model ?? '' } : null;
}

// Read when the dashboard builds. Role files live in this repository, so a role change on main redeploys the dashboard.
const files = import.meta.glob<string>('../../company/roles/*.md', { query: '?raw', import: 'default', eager: true });

export const ROLES: RoleMap = new Map(Object.values(files).flatMap(text => {
  const r = parseRoleFront(text);
  return r ? [[r.id, { title: r.title, team: r.team, model: r.model }] as [string, RoleInfo]] : [];
}));
```

`dashboard/src/derive.ts`:

```ts
import type { EventRow, Job, Review, RoleMap, Snapshot, Stage, State, WorkItem } from './types';
import { boostActive, effectiveCap, liveWindows } from './usage';
import { elapsed, pct, tokens } from './format';

const DAY = 86_400_000;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const utcDay = (d: Date | string) => new Date(d).toISOString().slice(0, 10);

/** "review-board" → "Review board" */
export const sentence = (s: string) => {
  const t = s.replace(/[-_]/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** The engine's roleIdOf (company/harness/src/roles.ts): engineer-2 → engineer. */
export const roleOf = (employee: string) => employee.replace(/-\d+$/, '');

export function displayName(employee: string, role: string, roles: RoleMap): string {
  const base = roles.get(role)?.title ?? sentence(role);
  const n = employee === role ? undefined : /-(\d+)$/.exec(employee)?.[1];
  return n ? `${base} ${n}` : base;
}

export const nameOf = (id: string, s: Snapshot, roles: RoleMap) =>
  displayName(id, s.employees.find(e => e.id === id)?.role ?? roleOf(id), roles);

const itemLabel = (items: WorkItem[], id: number | null) => {
  if (id == null) return null;
  const w = items.find(i => i.id === id);
  return w ? `#${id} ${w.title}` : `#${id}`;
};

export interface Kpi { label: string; value: string; note: string }

export function headline(s: Snapshot, roles: RoleMap, now: Date): Kpi[] {
  const count = (states: State[]) => s.employees.filter(e => states.includes(e.state)).length;
  const stage = (st: Stage) => s.items.filter(w => w.stage === st);
  const week = liveWindows(now, s.settings, s.usage).find(w => w.type === 'seven_day');
  const top = [...s.report.by_employee].sort((a, b) => b.today - a.today)[0];
  const today = s.report.by_employee.reduce((t, e) => t + e.today, 0);
  const shipped = stage('released').filter(w => Date.parse(w.updated_at) > now.getTime() - 7 * DAY).length;
  const broken = stage('broken').length;
  const review = stage('checks');
  return [
    { label: 'Working now', value: `${count(['working'])} / ${s.employees.length}`, note: `${count(['waiting', 'queued'])} waiting, ${count(['off'])} off shift` },
    { label: 'Plan used this week', value: week?.util != null ? pct(week.util) : '–',
      note: `New shifts stop at ${pct(effectiveCap(s.settings, now))}${boostActive(s.settings, now) ? ' (boosted)' : ''}` },
    { label: 'Tokens today', value: tokens(today), note: top && top.today > 0 ? `Most: ${nameOf(top.employee, s, roles)}` : 'No shifts yet today' },
    { label: 'Ideas being debated', value: String(stage('debate').length),
      note: `${plural(s.decisions.filter(d => utcDay(d.created_at) === utcDay(now)).length, 'decision')} today` },
    { label: 'Changes in review', value: String(review.length), note: review.length ? review.map(w => `#${w.id}`).join(', ') : 'None' },
    { label: 'Shipped this week', value: String(shipped), note: broken ? `${plural(broken, 'release')} broken` : 'None broken' },
  ];
}

export interface PersonRow {
  id: string; name: string; team: string; model: string; state: State; stateLabel: string;
  doing: string; item: string | null; shiftFor: string; tokensToday: number;
}
const STATE_RANK: Record<State, number> = { working: 0, waiting: 1, queued: 1, off: 2 };
const STATE_LABEL: Record<State, string> = { working: 'Working', waiting: 'Waiting', queued: 'Queued', off: 'Off shift' };

/** The "Everyone, right now" table: working first, then waiting or queued, then off shift; by name within each. */
export function everyone(s: Snapshot, roles: RoleMap, now: Date): PersonRow[] {
  const today = new Map(s.report.by_employee.map(e => [e.employee, e.today]));
  return s.employees.map(e => {
    const r = roles.get(e.role);
    const item = itemLabel(s.items, e.work_item);
    const doing = e.state === 'off' ? '' : e.state === 'queued' ? 'Starting soon' : e.status_line || (item ? 'Working on it' : 'Starting');
    return {
      id: e.id, name: displayName(e.id, e.role, roles), team: r?.team ? sentence(r.team) : '–', model: r?.model ? sentence(r.model) : '–',
      state: e.state, stateLabel: STATE_LABEL[e.state], doing, item,
      shiftFor: e.state === 'working' ? elapsed(e.shift_started, now) : '–', tokensToday: today.get(e.id) ?? 0,
    };
  }).sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || a.name.localeCompare(b.name));
}

const COLUMNS: { name: string; stages: Stage[] }[] = [
  { name: 'Debating', stages: ['debate'] },
  { name: 'Approved', stages: ['decided', 'plan', 'design'] },
  { name: 'Building', stages: ['build', 'broken'] },
  { name: 'In review', stages: ['checks'] },
  { name: 'Shipped', stages: ['released'] },
];
const STAGE_NOTE: Partial<Record<Stage, string>> = { decided: 'Approved', plan: 'Planning', design: 'Designing', build: 'Building', broken: 'Release failed' };
export const CARDS_PER_COLUMN = 8;
export interface Column { name: string; cards: { id: number; title: string; note: string }[]; more: number }

/** The idea board: newest first in each column; shipped work from the last 7 days; rejected and parked work left off. */
export function ideaColumns(items: WorkItem[], now: Date): Column[] {
  const weekAgo = now.getTime() - 7 * DAY;
  return COLUMNS.map(c => {
    const all = items
      .filter(w => c.stages.includes(w.stage) && (w.stage !== 'released' || Date.parse(w.updated_at) > weekAgo))
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
    const note = (w: WorkItem) => [`#${w.id}`, c.stages.length > 1 ? STAGE_NOTE[w.stage] : undefined, w.kind === 'bug' ? 'Bug' : undefined]
      .filter(Boolean).join(' · ');
    return { name: c.name, cards: all.slice(0, CARDS_PER_COLUMN).map(w => ({ id: w.id, title: w.title, note: note(w) })),
      more: Math.max(0, all.length - CARDS_PER_COLUMN) };
  });
}

export type CheckState = 'passed' | 'blocked' | 'running' | 'waiting';
export const CHECK_STATE_LABEL: Record<CheckState, string> = { passed: 'Passed', blocked: 'Changes asked', running: 'Reviewing now', waiting: 'Waiting' };
export interface CheckRow { check: string; label: string; by: string; state: CheckState }
const CHECK_ORDER = ['ceo-approval', 'design', 'accessibility', 'words', 'code-review', 'security', 'tests', 'legal', 'claims'];
const CHECK_LABEL: Record<string, string> = { 'ceo-approval': 'CEO approval' };

/**
 * The checks of one change: every check with a review or a pending check job. A pending job wins (a re-check after
 * a fix); otherwise the latest review decides, as the engine's checkStatus does: a block whose findings were all
 * refuted counts as passed.
 */
export function checksFor(item: number, reviews: Review[], jobs: Job[]): CheckRow[] {
  const mine = reviews.filter(r => r.work_item === item);
  const pending = jobs.filter(j => j.work_item === item && j.kind.startsWith('check:') && (j.state === 'queued' || j.state === 'running'));
  const names = new Set([...mine.map(r => r.check_name), ...pending.map(j => j.kind.slice('check:'.length))]);
  const rank = (c: string) => (CHECK_ORDER.includes(c) ? CHECK_ORDER.indexOf(c) : CHECK_ORDER.length);
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).map((check): CheckRow => {
    const label = CHECK_LABEL[check] ?? sentence(check);
    const jobsFor = pending.filter(j => j.kind === `check:${check}`);
    const job = jobsFor.find(j => j.state === 'running') ?? jobsFor[0];
    if (job) return { check, label, by: job.employee ?? job.role, state: job.state === 'running' ? 'running' : 'waiting' };
    const last = mine.filter(r => r.check_name === check).sort((a, b) => b.id - a.id)[0]!;
    const passed = last.verdict === 'pass' || (last.findings.length > 0 && last.findings.every(f => f.ruling === 'refuted'));
    return { check, label, by: last.reviewer, state: passed ? 'passed' : 'blocked' };
  });
}

/** One timeline line. Event kinds come from company/harness/src/events.ts. */
export function eventText(e: EventRow): string {
  const what = [e.tool, e.target].filter(Boolean).join(' ');
  if (e.kind === 'tool') return what;
  if (e.kind === 'deny') return `Blocked: ${[what, e.text].filter(Boolean).join(' — ')}`;
  if (e.kind === 'end') return `Shift ended (${e.text ?? 'no reason given'})`;
  return e.text ?? what;
}

const WINDOW_LABEL: Record<string, string> = {
  five_hour: '5-hour window', seven_day: 'This week', seven_day_opus: 'This week, Opus', seven_day_sonnet: 'This week, Sonnet',
};
export const windowLabel = (type: string) => WINDOW_LABEL[type] ?? sentence(type);
```

- [ ] **Step 4: Run the tests**

Run: `cd dashboard && npx vitest run && npx tsc --noEmit`
Expected: every test passes, with no type errors.

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/roles.ts dashboard/src/derive.ts dashboard/test/fixture.ts dashboard/test/roles.test.ts dashboard/test/derive.test.ts
git commit -F - <<'EOF'
Company dashboard: role names from company/roles, and what board B shows

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 5: Loading the notebook, live updates and the owner controls

**Files:**
- Create: `dashboard/src/data.ts`, `dashboard/src/actions.ts`
- Test: `dashboard/test/data.test.ts`, `dashboard/test/actions.test.ts`

**Interfaces:**
- Consumes: `types.ts` (`Snapshot` and row types)
- Produces:
  - `data.ts`:
    - `LIVE_TABLES`
    - `loadSnapshot(db: SupabaseClient): Promise<Snapshot>`, which throws `"<table>: <message>"`
    - `loadTimeline(db, employee): Promise<EventRow[]>`, newest first, at most 150
    - `useNotebook(db): { snap: Snapshot | null; error: string | null; reload(): Promise<void> }`
    - `useTimeline(db, employee | null): EventRow[]`
  - `actions.ts`:
    - `type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>`
    - `interface Actions { setPaused(p: boolean): Promise<void>; boost(percent: number): Promise<Date>; endBoost(): Promise<void>; setCap(percent: number): Promise<void> }`
    - `makeActions(rpc, after): Actions`
    - `BOOST_CHOICES = [60, 75, 90]`, `CAP_CHOICES = 10…90 in steps of 5`
    - `sendSignInLink(auth, email, redirectTo): Promise<void>`

- [ ] **Step 1: Write the failing tests**

`dashboard/test/actions.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { makeActions, sendSignInLink, type Rpc } from '../src/actions';

function fakeRpc(result: { data?: unknown; error?: { message: string } } = {}) {
  const calls: [string, unknown][] = [];
  const rpc: Rpc = (fn, args) => {
    calls.push([fn, args]);
    return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
  };
  return { rpc, calls };
}

describe('owner controls', () => {
  it('pause, boost, end the boost and set the cap through the owner functions, then reload', async () => {
    const { rpc, calls } = fakeRpc({ data: '2026-12-17T18:00:00+00:00' });
    let reloads = 0;
    const a = makeActions(rpc, () => { reloads++; });
    await a.setPaused(true);
    expect((await a.boost(75)).toISOString()).toBe('2026-12-17T18:00:00.000Z');
    await a.endBoost();
    await a.setCap(20);
    expect(calls).toEqual([['set_paused', { p: true }], ['set_boost', { p_cap: 0.75 }], ['clear_boost', undefined], ['set_usage_cap', { p_cap: 0.2 }]]);
    expect(reloads).toBe(4);
  });

  it('refuse values out of range before calling the notebook', async () => {
    const { rpc, calls } = fakeRpc();
    const a = makeActions(rpc, () => {});
    await expect(a.boost(95)).rejects.toThrow('Boost must be between 50% and 90%.');
    await expect(a.boost(40)).rejects.toThrow('Boost must be between 50% and 90%.');
    await expect(a.setCap(5)).rejects.toThrow('The cap must be between 10% and 90%.');
    expect(calls).toEqual([]);
  });

  it("pass the notebook's refusal on", async () => {
    const { rpc } = fakeRpc({ error: { message: 'not allowed' } });
    await expect(makeActions(rpc, () => {}).setPaused(false)).rejects.toThrow('not allowed');
  });

  it('send a sign-in link that returns to this page', async () => {
    const sent: unknown[] = [];
    const auth = { signInWithOtp: async (o: { email: string; options: { emailRedirectTo: string } }) => { sent.push(o); return { error: null }; } };
    await sendSignInLink(auth, '  owner@example.com ', 'https://dashboard.example');
    expect(sent).toEqual([{ email: 'owner@example.com', options: { emailRedirectTo: 'https://dashboard.example' } }]);
    await expect(sendSignInLink(auth, 'nope', 'https://dashboard.example')).rejects.toThrow('Enter an email address.');
  });
});
```

`dashboard/test/data.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { loadSnapshot, loadTimeline } from '../src/data';
import { EVENTS, SNAP } from './fixture';

type Result = { data: unknown; error: { message: string } | null };

/** A stand-in for supabase-js: every query-builder call is recorded, and awaiting a query gives its table's rows. */
function fakeDb(tables: Record<string, unknown[]>, rpcs: Record<string, unknown> = {}, failing?: string) {
  const calls: string[] = [];
  const query = (table: string) => {
    let single = false;
    const q: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'in', 'order', 'limit']) {
      q[m] = (...args: unknown[]) => { calls.push(`${table}.${m}(${JSON.stringify(args)})`); return q; };
    }
    q.single = () => { single = true; return q; };
    q.then = (ok: (r: Result) => unknown, bad?: (e: unknown) => unknown) =>
      Promise.resolve<Result>(failing === table ? { data: null, error: { message: 'boom' } }
        : { data: single ? tables[table]?.[0] : tables[table] ?? [], error: null }).then(ok, bad);
    return q;
  };
  const db = { from: (t: string) => query(t), rpc: (fn: string) => Promise.resolve({ data: rpcs[fn] ?? null, error: null }) };
  return { db: db as unknown as SupabaseClient, calls };
}

const tables = {
  settings: [SNAP.settings], employees: SNAP.employees, usage: SNAP.usage, work_items: SNAP.items,
  reviews: SNAP.reviews, jobs: SNAP.jobs, decisions: SNAP.decisions,
};

describe('loadSnapshot', () => {
  it('assembles a snapshot, reading reviews only for the changes in review', async () => {
    const { db, calls } = fakeDb(tables, { usage_report: SNAP.report });
    expect(await loadSnapshot(db)).toEqual(SNAP);
    expect(calls).toContain('reviews.in(["work_item",[12]])');
    expect(calls).toContain('jobs.in(["state",["queued","running"]])');
  });

  it('skips reviews when nothing is in review', async () => {
    const { db, calls } = fakeDb({ ...tables, work_items: SNAP.items.filter(w => w.stage !== 'checks') }, { usage_report: SNAP.report });
    expect((await loadSnapshot(db)).reviews).toEqual([]);
    expect(calls.some(c => c.startsWith('reviews.'))).toBe(false);
  });

  it('names the table that failed', async () => {
    const { db } = fakeDb(tables, { usage_report: SNAP.report }, 'employees');
    await expect(loadSnapshot(db)).rejects.toThrow('employees: boom');
  });
});

describe('loadTimeline', () => {
  it("reads one employee's newest events", async () => {
    const { db, calls } = fakeDb({ events: EVENTS });
    expect(await loadTimeline(db, 'engineer-1')).toEqual(EVENTS);
    expect(calls).toContain('events.eq(["employee","engineer-1"])');
    expect(calls).toContain('events.order(["id",{"ascending":false}])');
  });
});
```

Run: `cd dashboard && npx vitest run test/actions.test.ts test/data.test.ts`
Expected: FAIL, because `../src/actions` and `../src/data` do not exist.

- [ ] **Step 2: Write `actions.ts`**

`dashboard/src/actions.ts`:

```ts
/** Every write the dashboard makes. The notebook checks for the owner again (company/harness/sql/supabase.sql). */
export type Rpc = (fn: string, args?: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

export interface Actions {
  setPaused(paused: boolean): Promise<void>;
  /** Raises the cap to `percent` until the next weekly reset; returns when the boost ends. */
  boost(percent: number): Promise<Date>;
  endBoost(): Promise<void>;
  setCap(percent: number): Promise<void>;
}

export const BOOST_CHOICES = [60, 75, 90];
export const CAP_CHOICES = Array.from({ length: 17 }, (_, i) => 10 + 5 * i);

async function call(rpc: Rpc, fn: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await rpc(fn, args);
  if (error) throw new Error(error.message);
  return data;
}

/** The four owner controls. `after` runs once a write lands (the page reloads its snapshot). */
export function makeActions(rpc: Rpc, after: () => unknown): Actions {
  return {
    async setPaused(paused) {
      await call(rpc, 'set_paused', { p: paused });
      await after();
    },
    async boost(percent) {
      if (!(percent >= 50 && percent <= 90)) throw new Error('Boost must be between 50% and 90%.');
      const until = await call(rpc, 'set_boost', { p_cap: percent / 100 });
      await after();
      return new Date(String(until));
    },
    async endBoost() {
      await call(rpc, 'clear_boost');
      await after();
    },
    async setCap(percent) {
      if (!(percent >= 10 && percent <= 90)) throw new Error('The cap must be between 10% and 90%.');
      await call(rpc, 'set_usage_cap', { p_cap: percent / 100 });
      await after();
    },
  };
}

interface OtpAuth {
  signInWithOtp(o: { email: string; options: { emailRedirectTo: string } }): PromiseLike<{ error: { message: string } | null }>;
}

/** Emails a sign-in link that comes back to `redirectTo`. Only the owner's account then sees anything (is_owner()). */
export async function sendSignInLink(auth: OtpAuth, email: string, redirectTo: string): Promise<void> {
  const clean = email.trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(clean)) throw new Error('Enter an email address.');
  const { error } = await auth.signInWithOtp({ email: clean, options: { emailRedirectTo: redirectTo } });
  if (error) throw new Error(error.message);
}
```

- [ ] **Step 3: Write `data.ts`**

`dashboard/src/data.ts`:

```ts
import { useCallback, useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Decision, Employee, EventRow, Job, Review, Settings, Snapshot, UsageReport, UsageRow, WorkItem } from './types';

/** Tables whose changes reload the page (spec §7's five, plus settings, jobs and decisions). */
export const LIVE_TABLES = ['employees', 'work_items', 'reviews', 'usage', 'settings', 'jobs', 'decisions'];

const SETTINGS = 'paused,paused_reason,releases_paused,releases_paused_reason,usage_cap,boost_cap,boost_until,auth_mode,auth_retry_at,max_concurrent';
const ITEMS = 'id,kind,title,stage,author,owner,size,pr,created_at,updated_at';
const JOBS = 'id,role,employee,work_item,kind,state,created_at,started_at';
const REVIEWS = 'id,work_item,check_name,reviewer,verdict,findings,commit_sha,created_at';
const EVENTS = 'id,shift,at,kind,tool,target,text';

type Res = { data: unknown; error: { message: string } | null };
function must<T>(what: string, r: Res): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
}

/** Everything the page shows, in one round of reads. Row-level security gives these rows to the owner only. */
export async function loadSnapshot(db: SupabaseClient): Promise<Snapshot> {
  const [settings, employees, usage, items, jobs, decisions, report] = await Promise.all([
    db.from('settings').select(SETTINGS).eq('id', 1).single(),
    db.from('employees').select('*').order('id'),
    db.from('usage').select('*'),
    db.from('work_items').select(ITEMS).order('updated_at', { ascending: false }).limit(300),
    db.from('jobs').select(JOBS).in('state', ['queued', 'running']).limit(500),
    db.from('decisions').select('*').order('id', { ascending: false }).limit(30),
    db.rpc('usage_report'),
  ]);
  const snap: Snapshot = {
    settings: must<Settings>('settings', settings),
    employees: must<Employee[]>('employees', employees),
    usage: must<UsageRow[]>('usage', usage),
    items: must<WorkItem[]>('work_items', items),
    reviews: [],
    jobs: must<Job[]>('jobs', jobs),
    decisions: must<Decision[]>('decisions', decisions),
    report: must<UsageReport>('usage_report', report),
  };
  const inReview = snap.items.filter(w => w.stage === 'checks').map(w => w.id);
  if (inReview.length) snap.reviews = must<Review[]>('reviews', await db.from('reviews').select(REVIEWS).in('work_item', inReview).order('id'));
  return snap;
}

/** One employee's newest events, newest first. */
export async function loadTimeline(db: SupabaseClient, employee: string): Promise<EventRow[]> {
  return must<EventRow[]>('events', await db.from('events').select(EVENTS).eq('employee', employee).order('id', { ascending: false }).limit(150));
}

let channels = 0;

/**
 * The snapshot, kept live: Realtime changes on LIVE_TABLES reload it (at most once a second), a 60-second poll covers a
 * dropped socket, and returning to the tab reloads at once. A failed reload keeps the last snapshot and sets `error`.
 */
export function useNotebook(db: SupabaseClient) {
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    try {
      setSnap(await loadSnapshot(db));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [db]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { timer ??= setTimeout(() => { timer = undefined; void reload(); }, 1000); };
    void reload();
    const ch = db.channel(`notebook-${++channels}`);
    for (const table of LIVE_TABLES) ch.on('postgres_changes', { event: '*', schema: 'public', table }, soon);
    ch.subscribe();
    const poll = setInterval(() => void reload(), 60_000);
    const onVisible = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      void db.removeChannel(ch);
    };
  }, [db, reload]);

  return { snap, error, reload };
}

/** The open timeline's events, reloaded (at most once a second) as that employee's new events arrive. */
export function useTimeline(db: SupabaseClient, employee: string | null): EventRow[] {
  const [events, setEvents] = useState<EventRow[]>([]);
  useEffect(() => {
    setEvents([]);
    if (!employee) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => loadTimeline(db, employee).then(e => { if (live) setEvents(e); }, () => {});
    void load();
    const ch = db.channel(`events-${++channels}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'events', filter: `employee=eq.${employee}` },
        () => { timer ??= setTimeout(() => { timer = undefined; void load(); }, 1000); })
      .subscribe();
    return () => { live = false; clearTimeout(timer); void db.removeChannel(ch); };
  }, [db, employee]);
  return events;
}
```

- [ ] **Step 4: Run the tests**

Run: `cd dashboard && npx vitest run && npx tsc --noEmit`
Expected: every test passes, with no type errors.

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/data.ts dashboard/src/actions.ts dashboard/test/data.test.ts dashboard/test/actions.test.ts
git commit -F - <<'EOF'
Company dashboard: notebook snapshot, live updates and the owner controls

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 6: Controls, usage tables and the timeline

**Files:**
- Create: `dashboard/src/Controls.tsx`, `dashboard/src/Usage.tsx`, `dashboard/src/Timeline.tsx`, `dashboard/test/html.ts`
- Test: `dashboard/test/views.test.tsx`

**Interfaces:**
- Consumes:
  - `Actions`, `BOOST_CHOICES` and `CAP_CHOICES` from `actions.ts`
  - `boostActive`, `effectiveCap`, `liveWindows` from `usage.ts`
  - `windowLabel` and `eventText` from `derive.ts`
  - `when`, `clock`, `day`, `pct` and `tokens` from `format.ts`
- Produces:
  - `PauseButton({ paused, actions })`
  - `Limits({ settings, usage, now, timeZone?, actions })`
  - `UsageTables({ report, name })`
  - `Timeline({ name, events, timeZone?, onClose })`
  - `html(el): string` in `test/html.ts`: `renderToString` with React's `<!-- -->` text separators removed

- [ ] **Step 1: Write the failing tests**

`dashboard/test/html.ts`:

```ts
import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';

/** Server-rendered HTML without React's <!-- --> separators between text nodes, so tests can match whole phrases. */
export const html = (el: ReactElement) => renderToString(el).replace(/<!-- -->/g, '');
```

`dashboard/test/views.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { Limits, PauseButton } from '../src/Controls';
import { UsageTables } from '../src/Usage';
import { Timeline } from '../src/Timeline';
import { nameOf } from '../src/derive';
import type { Actions } from '../src/actions';
import { EVENTS, NOW, ROLES, SNAP } from './fixture';
import { html } from './html';

const actions: Actions = { setPaused: async () => {}, boost: async () => new Date(), endBoost: async () => {}, setCap: async () => {} };

describe('PauseButton', () => {
  it('says what pressing it will do', () => {
    expect(html(<PauseButton paused={false} actions={actions} />)).toContain('Pause company');
    expect(html(<PauseButton paused actions={actions} />)).toContain('Resume company');
  });
});

describe('Limits', () => {
  it('shows each live window against the cap, and offers a boost', () => {
    const h = html(<Limits settings={SNAP.settings} usage={SNAP.usage} now={NOW} timeZone="UTC" actions={actions} />);
    for (const s of ['Usage and limits', '5-hour window', 'This week', '12%', '31%', 'resets Thu 17 Dec, 6:00 pm', 'under <strong>50%</strong>.',
      'Usage cap', 'Set cap', 'Boost to', 'Boost until the weekly reset']) expect(h, s).toContain(s);
  });

  it('shows an active boost and offers to end it', () => {
    const settings = { ...SNAP.settings, boost_cap: 0.75, boost_until: '2026-12-17T18:00:00Z' };
    const h = html(<Limits settings={settings} usage={SNAP.usage} now={NOW} timeZone="UTC" actions={actions} />);
    expect(h).toContain('<strong>75%</strong>: boosted until Thu 17 Dec, 6:00 pm, normally 50%.');
    expect(h).toContain('End boost');
    expect(h).not.toContain('Boost until the weekly reset');
  });

  it('says when no usage is known yet', () => {
    expect(html(<Limits settings={SNAP.settings} usage={[]} now={NOW} timeZone="UTC" actions={actions} />)).toContain('No usage reported yet.');
  });
});

describe('UsageTables', () => {
  it('shows tokens by employee, work item and day', () => {
    const h = html(<UsageTables report={SNAP.report} name={id => nameOf(id, SNAP, ROLES)} />);
    for (const s of ['By employee', 'Engineer 2', '530k', '2.1M', 'By work item, 7 days', '#16 Faster school search', 'Routines and triage',
      'By day, 14 days', 'Wed 9 Dec', '1.8M']) expect(h, s).toContain(s);
  });
});

describe('Timeline', () => {
  it("lists one employee's events by shift, newest first", () => {
    const h = html(<Timeline name="Engineer 1" events={EVENTS} timeZone="UTC" onClose={() => {}} />);
    for (const s of ['Engineer 1: recent activity', 'Shift 77', 'Shift 70', '1:55 pm', 'Edit src/app/EssayPage.tsx',
      'Blocked: Bash printenv — Reading the environment is not allowed.', 'Close']) expect(h, s).toContain(s);
    expect(h.indexOf('Shift 77')).toBeLessThan(h.indexOf('Shift 70'));
  });

  it('says when nothing is recorded', () => {
    expect(html(<Timeline name="QA tester" events={[]} onClose={() => {}} />)).toContain('Nothing recorded yet.');
  });
});
```

Run: `cd dashboard && npx vitest run test/views.test.tsx`
Expected: FAIL, because the three components do not exist.

- [ ] **Step 2: Write the components**

`dashboard/src/Controls.tsx`:

```tsx
import { useEffect, useState } from 'react';
import type { Settings, UsageRow } from './types';
import { boostActive, effectiveCap, liveWindows } from './usage';
import { BOOST_CHOICES, CAP_CHOICES, type Actions } from './actions';
import { windowLabel } from './derive';
import { pct, when } from './format';

/** Runs one control at a time and keeps its error to show. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (f: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function PauseButton({ paused, actions }: { paused: boolean; actions: Actions }) {
  const a = useAction();
  return (
    <>
      <button type="button" className="ghost" disabled={a.busy} onClick={() => void a.run(() => actions.setPaused(!paused))}>
        {paused ? 'Resume company' : 'Pause company'}
      </button>
      {a.error && <span className="error" role="alert">{a.error}</span>}
    </>
  );
}

interface LimitsProps { settings: Settings; usage: UsageRow[]; now: Date; timeZone?: string; actions: Actions }

/** Live usage against the cap, and the cap and boost controls. */
export function Limits({ settings: s, usage, now, timeZone, actions }: LimitsProps) {
  const a = useAction();
  const cap = effectiveCap(s, now);
  const boosted = boostActive(s, now);
  const windows = liveWindows(now, s, usage);
  const current = Math.round(s.usage_cap * 100);
  const [capPick, setCapPick] = useState(current);
  const [boostPick, setBoostPick] = useState(75);
  useEffect(() => setCapPick(current), [current]);
  const caps = [...new Set([...CAP_CHOICES, current])].sort((x, y) => x - y);
  return (
    <section aria-labelledby="limits">
      <h2 id="limits">Usage and limits</h2>
      <div className="card limits">
        <p>
          New shifts start only while every window is under <strong>{pct(cap)}</strong>
          {boosted ? `: boosted until ${when(s.boost_until!, timeZone)}, normally ${pct(s.usage_cap)}.` : '.'}
        </p>
        {windows.length === 0 ? (
          <p className="sub">No usage reported yet. The first shift reports it.</p>
        ) : windows.map(w => (
          <div className="window" key={w.type}>
            <span>{windowLabel(w.type)}</span>
            <div className="meter" role="img" aria-label={`${w.util == null ? 'Unknown' : pct(w.util)} used, against a cap of ${pct(cap)}`}>
              <span className="fill" style={{ width: `${Math.min(100, (w.util ?? 0) * 100)}%` }} />
              <span className="cap-mark" style={{ left: `${Math.min(100, cap * 100)}%` }} />
            </div>
            <span className="num">
              {w.util == null ? '–' : pct(w.util)}
              {w.status === 'rejected' && <strong className="error"> limit reached</strong>}
              <span className="sub">{`resets ${when(w.until, timeZone)}`}</span>
            </span>
          </div>
        ))}
        <div className="controls">
          <label className="control">
            Usage cap
            <select value={capPick} onChange={e => setCapPick(Number(e.target.value))}>
              {caps.map(c => <option key={c} value={c}>{c}%</option>)}
            </select>
          </label>
          <button type="button" className="plain" disabled={a.busy || capPick === current} onClick={() => void a.run(() => actions.setCap(capPick))}>
            Set cap
          </button>
          {boosted ? (
            <button type="button" className="plain" disabled={a.busy} onClick={() => void a.run(() => actions.endBoost())}>End boost</button>
          ) : (
            <>
              <label className="control">
                Boost to
                <select value={boostPick} onChange={e => setBoostPick(Number(e.target.value))}>
                  {BOOST_CHOICES.map(c => <option key={c} value={c}>{c}%</option>)}
                </select>
              </label>
              <button type="button" className="primary" disabled={a.busy} onClick={() => void a.run(() => actions.boost(boostPick))}>
                Boost until the weekly reset
              </button>
            </>
          )}
        </div>
        {a.error && <p className="error" role="alert">{a.error}</p>}
      </div>
    </section>
  );
}
```

`dashboard/src/Usage.tsx`:

```tsx
import type { UsageReport } from './types';
import { day, tokens } from './format';

/** Usage by employee, work item and day (public.usage_report). */
export function UsageTables({ report, name }: { report: UsageReport; name(id: string): string }) {
  const top = Math.max(1, ...report.by_day.map(d => d.tokens));
  return (
    <section aria-labelledby="usage">
      <h2 id="usage">Usage</h2>
      <p className="sub">Tokens as the budgets count them (cache reads at a tenth). Days are UTC days, like the daily budget.</p>
      <div className="row3">
        <div className="scroll">
          <table className="t">
            <caption>By employee</caption>
            <thead><tr><th scope="col">Employee</th><th scope="col">Today</th><th scope="col">7 days</th><th scope="col">Shifts</th></tr></thead>
            <tbody>
              {report.by_employee.length === 0 ? <tr><td colSpan={4}>No shifts yet.</td></tr> : report.by_employee.map(e => (
                <tr key={e.employee}>
                  <th scope="row">{name(e.employee)}</th>
                  <td className="num">{tokens(e.today)}</td>
                  <td className="num">{tokens(e.week)}</td>
                  <td className="num">{e.shifts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="scroll">
          <table className="t">
            <caption>By work item, 7 days</caption>
            <thead><tr><th scope="col">Work item</th><th scope="col">Tokens</th><th scope="col">Shifts</th></tr></thead>
            <tbody>
              {report.by_task.length === 0 ? <tr><td colSpan={3}>No shifts yet.</td></tr> : report.by_task.map(t => (
                <tr key={t.work_item ?? 'none'}>
                  <th scope="row">{t.work_item == null ? 'Routines and triage' : `#${t.work_item} ${t.title ?? ''}`}</th>
                  <td className="num">{tokens(t.tokens)}</td>
                  <td className="num">{t.shifts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="scroll">
          <table className="t">
            <caption>By day, 14 days</caption>
            <thead><tr><th scope="col">Day</th><th scope="col">Tokens</th></tr></thead>
            <tbody>
              {report.by_day.length === 0 ? <tr><td colSpan={2}>No shifts yet.</td></tr> : report.by_day.map(d => (
                <tr key={d.day}>
                  <th scope="row">{day(d.day)}</th>
                  <td>
                    <div className="barcell">
                      <span className="track"><span className="bar" style={{ width: `${(d.tokens / top) * 100}%` }} /></span>
                      <span className="num">{tokens(d.tokens)}</span>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
```

`dashboard/src/Timeline.tsx`:

```tsx
import { Fragment, useEffect, useRef } from 'react';
import type { EventRow } from './types';
import { eventText } from './derive';
import { clock } from './format';

interface Props { name: string; events: EventRow[]; timeZone?: string; onClose(): void }

/** One employee's recent events, newest first, marked by shift. */
export function Timeline({ name, events, timeZone, onClose }: Props) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, [name]);
  return (
    <section ref={ref} className="card timeline" aria-labelledby="timeline">
      <div className="split">
        <h2 id="timeline">{name}: recent activity</h2>
        <button type="button" className="plain" onClick={onClose}>Close</button>
      </div>
      {events.length === 0 ? <p className="sub">Nothing recorded yet.</p> : (
        <ol>
          {events.map((e, i) => (
            <Fragment key={e.id}>
              {(i === 0 || events[i - 1].shift !== e.shift) && <li className="shift-mark">Shift {e.shift}</li>}
              <li className="ev">
                <time dateTime={e.at}>{clock(e.at, timeZone)}</time>
                <span className={`kind ${e.kind}`}>{e.kind}</span>
                <span>{eventText(e)}</span>
              </li>
            </Fragment>
          ))}
        </ol>
      )}
    </section>
  );
}
```

- [ ] **Step 3: Run the tests**

Run: `cd dashboard && npx vitest run && npx tsc --noEmit`
Expected: every test passes, with no type errors.

- [ ] **Step 4: Commit**

```bash
git add dashboard/src/Controls.tsx dashboard/src/Usage.tsx dashboard/src/Timeline.tsx dashboard/test/html.ts dashboard/test/views.test.tsx
git commit -F - <<'EOF'
Company dashboard: pause, cap and boost controls, usage tables, timeline

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 7: Board B, composed, plus a dev-only preview page

**Files:**
- Create: `dashboard/src/Dashboard.tsx`, `dashboard/src/preview.tsx`, `dashboard/preview.html`
- Test: `dashboard/test/dashboard.test.tsx`

**Interfaces:**
- Consumes: everything from Tasks 3–6
- Produces: `Dashboard(props: DashboardProps)`, where `DashboardProps` holds:
  - `snap: Snapshot`, `roles: RoleMap`, `now: Date`, `timeZone?: string`, `error?: string | null`
  - `actions: Actions`
  - `timeline: { employee: string; events: EventRow[] } | null`
  - `onTimeline(employee: string | null): void`, `onSignOut(): void`

  The preview page at `/preview.html` runs on `npm run dev` only. `vite build` builds `index.html` alone.

- [ ] **Step 1: Write the failing tests**

`dashboard/test/dashboard.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { Dashboard, type DashboardProps } from '../src/Dashboard';
import type { Actions } from '../src/actions';
import { EVENTS, NOW, ROLES, SNAP } from './fixture';
import { html } from './html';

const actions: Actions = { setPaused: async () => {}, boost: async () => new Date(), endBoost: async () => {}, setCap: async () => {} };
const base: DashboardProps = { snap: SNAP, roles: ROLES, now: NOW, timeZone: 'UTC', actions, timeline: null, onTimeline: () => {}, onSignOut: () => {} };
const withSettings = (s: Partial<DashboardProps['snap']['settings']>) => ({ ...SNAP, settings: { ...SNAP.settings, ...s } });

describe('Dashboard', () => {
  it('lays out board B', () => {
    const h = html(<Dashboard {...base} />);
    for (const s of ['Quad Co. control room', 'Thu 10 Dec, 1:56 pm', 'Pause company', 'Sign out', 'Working now', '5 / 8',
      'Everyone, right now', 'Engineer 2', 'Building Quad to check the change works', '#16 Faster school search', '1:20',
      'Checks before going live', '#12 Counselor invites (PR 31)', 'Reviewing now', 'Passed', 'Waiting', 'Idea board', 'Debating · 2',
      'Shipped · 2', 'Usage and limits', 'Decision log', '#13 · Build the weekly summary for counselors', 'By employee']) expect(h, s).toContain(s);
    expect(h).not.toContain('The company is paused');
    expect(h).not.toContain('Releases are paused');
    expect(h).not.toContain('recent activity');
  });

  it('says why the company paused itself', () => {
    const h = html(<Dashboard {...base} snap={withSettings({ paused: true, paused_reason: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)' })} />);
    expect(h).toContain('The company is paused.');
    expect(h).toContain('It paused itself: renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits). Fix that, then resume.');
    expect(h).toContain('Resume company');
  });

  it('says when the owner paused it', () => {
    expect(html(<Dashboard {...base} snap={withSettings({ paused: true })} />)).toContain('You paused it. No new shifts start until you resume.');
  });

  it('shows that releases are paused, and why', () => {
    const h = html(<Dashboard {...base} snap={withSettings({ releases_paused: true, releases_paused_reason: 'Production deploys are not reported to GitHub.' })} />);
    expect(h).toContain('Releases are paused.');
    expect(h).toContain('Production deploys are not reported to GitHub.');
  });

  it("opens the chosen employee's timeline", () => {
    expect(html(<Dashboard {...base} timeline={{ employee: 'engineer-1', events: EVENTS }} />)).toContain('Engineer 1: recent activity');
  });

  it('keeps the last snapshot on screen when a reload fails', () => {
    expect(html(<Dashboard {...base} error="Failed to fetch" />)).toContain('The notebook did not answer (Failed to fetch). This is what it showed last.');
  });

  it('copes with an empty company', () => {
    const empty = { ...SNAP, employees: [], items: [], reviews: [], jobs: [], decisions: [], usage: [], report: { by_employee: [], by_task: [], by_day: [] } };
    const h = html(<Dashboard {...base} snap={empty} />);
    for (const s of ['No employees yet.', 'No change is in review.', 'No decisions yet.', 'No usage reported yet.']) expect(h, s).toContain(s);
  });
});
```

Run: `cd dashboard && npx vitest run test/dashboard.test.tsx`
Expected: FAIL, because `../src/Dashboard` does not exist.

- [ ] **Step 2: Write `Dashboard.tsx`**

`dashboard/src/Dashboard.tsx`:

```tsx
import type { EventRow, RoleMap, Settings, Snapshot } from './types';
import type { Actions } from './actions';
import { CHECK_STATE_LABEL, checksFor, everyone, headline, ideaColumns, nameOf } from './derive';
import { tokens, when } from './format';
import { Limits, PauseButton } from './Controls';
import { Timeline } from './Timeline';
import { UsageTables } from './Usage';

export interface DashboardProps {
  snap: Snapshot;
  roles: RoleMap;
  now: Date;
  /** Tests pass 'UTC'; the page uses the viewer's own time zone. */
  timeZone?: string;
  /** Set when the last reload failed; the page keeps showing the last snapshot. */
  error?: string | null;
  actions: Actions;
  timeline: { employee: string; events: EventRow[] } | null;
  onTimeline(employee: string | null): void;
  onSignOut(): void;
}

/** Board B, "Control room" (spec §7 and the approved mock-up). */
export function Dashboard({ snap, roles, now, timeZone, error, actions, timeline, onTimeline, onSignOut }: DashboardProps) {
  const s = snap.settings;
  const name = (id: string) => nameOf(id, snap, roles);
  const people = everyone(snap, roles, now);
  const inReview = snap.items.filter(w => w.stage === 'checks');
  return (
    <>
      <header className="top">
        <div className="brand">
          <span className={s.paused ? 'dot paused' : 'dot'} aria-hidden="true" />
          <h1>Quad Co. control room</h1>
        </div>
        <div className="top-right">
          <span className="clock">{when(now, timeZone)}</span>
          <PauseButton paused={s.paused} actions={actions} />
          <button type="button" className="ghost" onClick={onSignOut}>Sign out</button>
        </div>
      </header>
      <main className="page">
        {error && <p className="banner bad" role="alert">{`The notebook did not answer (${error}). This is what it showed last.`}</p>}
        <Banners settings={s} />
        <div className="kpis">
          {headline(snap, roles, now).map(k => (
            <div className="card kpi" key={k.label}>
              <span className="label">{k.label}</span>
              <span className="value">{k.value}</span>
              <span className="note">{k.note}</span>
            </div>
          ))}
        </div>

        <section aria-labelledby="everyone">
          <h2 id="everyone">Everyone, right now</h2>
          {people.length === 0 ? <p className="sub">No employees yet. They appear once the engine has seeded the roles.</p> : (
            <>
              <p className="sub">Choose a name to see what they have been doing.</p>
              <div className="scroll">
                <table className="t people">
                  <thead>
                    <tr>
                      <th scope="col">Employee</th>
                      <th scope="col" className="hide-sm">Team</th>
                      <th scope="col" className="hide-sm">Model</th>
                      <th scope="col">Status</th>
                      <th scope="col">Doing right now</th>
                      <th scope="col" className="hide-sm">Shift so far</th>
                      <th scope="col">Tokens today</th>
                    </tr>
                  </thead>
                  <tbody>
                    {people.map(p => (
                      <tr key={p.id}>
                        <th scope="row">
                          <button type="button" className="linkish" aria-pressed={timeline?.employee === p.id} onClick={() => onTimeline(p.id)}>{p.name}</button>
                        </th>
                        <td className="hide-sm">{p.team}</td>
                        <td className="hide-sm">{p.model}</td>
                        <td><span className={`chip ${p.state}`}>{p.stateLabel}</span></td>
                        <td>{p.doing || '–'}{p.item && <span className="sub">{p.item}</span>}</td>
                        <td className="num hide-sm">{p.shiftFor}</td>
                        <td className="num">{tokens(p.tokensToday)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        {timeline && <Timeline name={name(timeline.employee)} events={timeline.events} timeZone={timeZone} onClose={() => onTimeline(null)} />}

        <div className="row2">
          <section className="card narrow" aria-labelledby="checks">
            <h2 id="checks">Checks before going live</h2>
            {inReview.length === 0 ? <p className="sub">No change is in review.</p> : inReview.map(w => {
              const rows = checksFor(w.id, snap.reviews, snap.jobs);
              return (
                <div key={w.id}>
                  <h3>{`#${w.id} ${w.title}${w.pr ? ` (PR ${w.pr})` : ''}`}</h3>
                  {rows.length === 0 ? <p className="sub">No check has started.</p> : rows.map(c => (
                    <div className="gate" key={c.check}>
                      <span>{c.label}<span className="sub">{name(c.by)}</span></span>
                      <span className={`chip ${c.state}`}>{CHECK_STATE_LABEL[c.state]}</span>
                    </div>
                  ))}
                </div>
              );
            })}
          </section>

          <section className="wide" aria-labelledby="ideas">
            <h2 id="ideas">Idea board</h2>
            <div className="board">
              {ideaColumns(snap.items, now).map(c => (
                <div className="col" key={c.name}>
                  <h3 className="col-name">{`${c.name} · ${c.cards.length + c.more}`}</h3>
                  {c.cards.map(card => (
                    <div className="idea" key={card.id}>{card.title}<span className="sub">{card.note}</span></div>
                  ))}
                  {c.more > 0 && <span className="sub">{`and ${c.more} more`}</span>}
                </div>
              ))}
            </div>
          </section>
        </div>

        <Limits settings={s} usage={snap.usage} now={now} timeZone={timeZone} actions={actions} />

        <section aria-labelledby="decisions">
          <h2 id="decisions">Decision log</h2>
          {snap.decisions.length === 0 ? <p className="sub">No decisions yet.</p> : (
            <div className="scroll">
              <table className="t">
                <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Decision</th></tr></thead>
                <tbody>
                  {snap.decisions.map(d => (
                    <tr key={d.id}>
                      <td className="num">{when(d.created_at, timeZone)}</td>
                      <td>{name(d.decided_by)}</td>
                      <td>{`${d.work_item != null ? `#${d.work_item} · ` : ''}${d.what}`}<span className="sub">{d.why}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <UsageTables report={snap.report} name={name} />
      </main>
    </>
  );
}

/** paused_reason is set only when the company paused itself (the breaker); releases_paused by the release tool (I9). */
function Banners({ settings: s }: { settings: Settings }) {
  return (
    <>
      {s.paused && (
        <p className="banner bad" role="status">
          <strong>The company is paused.</strong>{' '}
          {s.paused_reason ? `It paused itself: ${s.paused_reason}. Fix that, then resume.` : 'You paused it. No new shifts start until you resume.'}
        </p>
      )}
      {s.releases_paused && (
        <p className="banner warn" role="status">
          <strong>Releases are paused.</strong>{' '}
          {`${s.releases_paused_reason ?? ''} Work goes on, but nothing ships until a deploy is seen working.`}
        </p>
      )}
    </>
  );
}
```

- [ ] **Step 3: Run the tests**

Run: `cd dashboard && npx vitest run && npx tsc --noEmit`
Expected: every test passes, with no type errors.

- [ ] **Step 4: Add the dev-only preview page**

`dashboard/preview.html`:

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Control room preview (fixture data)</title>
</head>
<body>
<div id="root"></div>
<script type="module" src="/src/preview.tsx"></script>
</body>
</html>
```

`dashboard/src/preview.tsx`:

```tsx
/**
 * Dev only: `npm run dev`, then /preview.html. The dashboard on test/fixture.ts data, with controls that change it in
 * the page. `?paused` and `?releases` start with those banners. vite build builds index.html only, so this never ships.
 */
import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-mono/400.css';
import './styles.css';
import { Dashboard } from './Dashboard';
import type { Actions } from './actions';
import type { Settings, Snapshot } from './types';
import { EVENTS, NOW, ROLES, SNAP } from '../test/fixture';

const q = new URLSearchParams(location.search);
const START: Snapshot = {
  ...SNAP,
  settings: {
    ...SNAP.settings,
    ...(q.has('paused') ? { paused: true, paused_reason: 'renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits)' } : {}),
    ...(q.has('releases') ? { releases_paused: true, releases_paused_reason: 'Production deploys are not reported to GitHub.' } : {}),
  },
};

function Preview() {
  const [snap, setSnap] = useState(START);
  const [who, setWho] = useState<string | null>(null);
  const set = (s: Partial<Settings>) => setSnap(v => ({ ...v, settings: { ...v.settings, ...s } }));
  const actions: Actions = {
    setPaused: async p => set({ paused: p, paused_reason: null }),
    boost: async percent => {
      const until = '2026-12-17T18:00:00Z';
      set({ boost_cap: percent / 100, boost_until: until });
      return new Date(until);
    },
    endBoost: async () => set({ boost_cap: null, boost_until: null }),
    setCap: async percent => set({ usage_cap: percent / 100 }),
  };
  return (
    <Dashboard snap={snap} roles={ROLES} now={NOW} actions={actions} timeline={who ? { employee: who, events: EVENTS } : null}
      onTimeline={setWho} onSignOut={() => window.alert('Sign out (preview)')} />
  );
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>);
```

Run: `cd dashboard && npm run build && ls dist`
Expected: the build passes and ends with `check-bundle: … no secrets`. `dist` holds `index.html` and `assets/`, and no `preview.html`.

- [ ] **Step 5: Commit**

```bash
git add dashboard/src/Dashboard.tsx dashboard/src/preview.tsx dashboard/preview.html dashboard/test/dashboard.test.tsx
git commit -F - <<'EOF'
Company dashboard: board B composed, with a dev-only fixture preview

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 8: Sign-in, the owner gate and the live page

The sign-in link uses Supabase's implicit flow. A PKCE link only works in the browser that asked for it; this one works on the phone even if it was requested on the Mac. New accounts are allowed only until setup-day step 21 turns sign-ups off. Step 20 needs that first sign-in to create the owner's account. After that, `is_owner()` in the database is the gate: anyone else who somehow signs in sees a "not this account" screen and reads nothing.

**Files:**
- Create: `dashboard/src/supabase.ts`, `dashboard/src/SignIn.tsx`
- Modify: `dashboard/src/App.tsx` (replace the whole file)
- Test: `dashboard/test/signin.test.tsx`

**Interfaces:**
- Consumes:
  - `Dashboard` (Task 7)
  - `useNotebook` and `useTimeline` (Task 5)
  - `makeActions`, `sendSignInLink` and `Rpc` (Task 5)
  - `ROLES` (Task 4)
- Produces:
  - `supabase`, the client
  - `SignIn({ send })`, `NotOwner({ email, onSignOut })`, `Waiting({ text })`
  - `App`

- [ ] **Step 1: Write the failing test**

`dashboard/test/signin.test.tsx`:

```tsx
import { describe, it, expect } from 'vitest';
import { NotOwner, SignIn, Waiting } from '../src/SignIn';
import { html } from './html';

describe('sign-in screens', () => {
  it('ask for the email', () => {
    const h = html(<SignIn send={async () => {}} />);
    expect(h).toContain('Quad Co. control room');
    expect(h).toContain('type="email"');
    expect(h).toContain('Email me a sign-in link');
  });

  it('turn away an account that is not the owner', () => {
    const h = html(<NotOwner email="someone@example.com" onSignOut={() => {}} />);
    expect(h).toContain('someone@example.com cannot see the company.');
    expect(h).toContain('Sign out');
  });

  it('say what they are waiting for', () => {
    expect(html(<Waiting text="Checking your account…" />)).toContain('Checking your account…');
  });
});
```

Run: `cd dashboard && npx vitest run test/signin.test.tsx`
Expected: FAIL, because `../src/SignIn` does not exist.

- [ ] **Step 2: Write the screens, the client and the app**

`dashboard/src/SignIn.tsx`:

```tsx
import { useState, type FormEvent } from 'react';

export function SignIn({ send }: { send(email: string): Promise<void> }) {
  const [email, setEmail] = useState('');
  const [state, setState] = useState<'idle' | 'sending' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setState('sending');
    setError(null);
    try {
      await send(email);
      setState('sent');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setState('idle');
    }
  };
  return (
    <main className="center">
      <form className="card signin" onSubmit={e => void submit(e)}>
        <h1>Quad Co. control room</h1>
        {state === 'sent' ? <p>Check your email for a sign-in link. It opens the dashboard on whichever device you read it.</p> : (
          <>
            <label className="control">
              Email
              <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} />
            </label>
            <button type="submit" className="primary" disabled={state === 'sending'}>
              {state === 'sending' ? 'Sending…' : 'Email me a sign-in link'}
            </button>
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </main>
  );
}

export function NotOwner({ email, onSignOut }: { email?: string; onSignOut(): void }) {
  return (
    <main className="center">
      <div className="card signin">
        <h1>Not this account</h1>
        <p>{`${email ?? 'This account'} cannot see the company. Only the owner's account can.`}</p>
        <button type="button" className="plain" onClick={onSignOut}>Sign out</button>
      </div>
    </main>
  );
}

export function Waiting({ text }: { text: string }) {
  return <main className="center"><p className="sub">{text}</p></main>;
}
```

`dashboard/src/supabase.ts`:

```ts
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
if (!url || !anonKey) {
  throw new Error('The dashboard is missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Set both in the Vercel project (or dashboard/.env.local), then rebuild.');
}

/**
 * The quad-company notebook, with its public anon key. Row-level security gives that key nothing; the owner's session
 * gives read access and the four owner functions. The implicit flow lets a sign-in link work on any device.
 */
export const supabase = createClient(url, anonKey, {
  auth: { flowType: 'implicit', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});
```

`dashboard/src/App.tsx` (replaces the title-only file from Task 2):

```tsx
import { useEffect, useMemo, useState } from 'react';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';
import { NotOwner, SignIn, Waiting } from './SignIn';
import { Dashboard } from './Dashboard';
import { useNotebook, useTimeline } from './data';
import { makeActions, sendSignInLink, type Rpc } from './actions';
import { ROLES } from './roles';

const rpc: Rpc = (fn, args) => supabase.rpc(fn, args);
const signOut = () => void supabase.auth.signOut();

export function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [owner, setOwner] = useState<boolean | undefined>(undefined);

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = supabase.auth.onAuthStateChange((_event, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const userId = session?.user.id;
  useEffect(() => {
    setOwner(undefined);
    if (!userId) return;
    let live = true;
    void supabase.rpc('is_owner').then(({ data, error }) => { if (live) setOwner(!error && data === true); });
    return () => { live = false; };
  }, [userId]);

  if (session === undefined) return <Waiting text="Loading…" />;
  if (!session) return <SignIn send={email => sendSignInLink(supabase.auth, email, window.location.origin)} />;
  if (owner === undefined) return <Waiting text="Checking your account…" />;
  if (!owner) return <NotOwner email={session.user.email} onSignOut={signOut} />;
  return <Live />;
}

function Live() {
  const { snap, error, reload } = useNotebook(supabase);
  const [who, setWho] = useState<string | null>(null);
  const events = useTimeline(supabase, who);
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const actions = useMemo(() => makeActions(rpc, reload), [reload]);
  if (!snap) return <Waiting text={error ? `The notebook did not answer: ${error}. Trying again every minute.` : 'Loading the company…'} />;
  return (
    <Dashboard snap={snap} roles={ROLES} now={now} error={error} actions={actions}
      timeline={who ? { employee: who, events } : null} onTimeline={setWho} onSignOut={signOut} />
  );
}
```

- [ ] **Step 3: Run the tests and the build**

Run: `cd dashboard && npm test && npm run build`
Expected: every test passes. The build ends with `check-bundle: … no secrets`.

- [ ] **Step 4: Commit**

```bash
git add dashboard/src/supabase.ts dashboard/src/SignIn.tsx dashboard/src/App.tsx dashboard/test/signin.test.tsx
git commit -F - <<'EOF'
Company dashboard: email sign-in, the owner gate and the live page

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

### Task 9: Local preview check, setup-day steps and the spec

**Files:**
- Create, but do not commit: `.claude/launch.json` and `dashboard/.env.local`, local preview only (`.env.*` is already ignored)
- Modify: `docs/company/setup-day-checklist.md` (steps 13, 20, 22, 30, 31)
- Modify: `docs/company/2026-12-10-company-design.md` (§6 access rules, §7)

- [ ] **Step 1: Start the dev server in the Browser pane**

Create `.claude/launch.json` (leave it uncommitted):

```json
{
  "version": "0.0.1",
  "configurations": [
    { "name": "dashboard-dev", "runtimeExecutable": "npm", "runtimeArgs": ["--prefix", "dashboard", "run", "dev", "--", "--port", "5175", "--strictPort"], "port": 5175 }
  ]
}
```

Create `dashboard/.env.local`. These are placeholders, not keys: the sign-in page renders without a network call.

```
VITE_SUPABASE_URL=https://example.supabase.co
VITE_SUPABASE_ANON_KEY=local-preview-placeholder
```

Start it with `preview_start` `{ name: "dashboard-dev" }`.

- [ ] **Step 2: Check the full board on fixture data, desktop width**

Navigate to `http://localhost:5175/preview.html` and take a screenshot. Compare it with board B in the mock-up (https://claude.ai/artifact/4NaUFm4hMhLVXApeoZwf9R): dark header with "Pause company", six KPI cards, the "Everyone, right now" table, checks beside the idea board. Then check, in the page:
- `read_console_messages` with `onlyErrors: true` returns nothing.
- Clicking "Engineer 1" opens "Engineer 1: recent activity", with "Shift 77" and "Shift 70" and a red `deny` line. "Close" removes it.
- "Pause company" turns into "Resume company", the red "You paused it." banner appears, and the header dot turns red. Pressing it again restores the page.
- "Boost until the weekly reset" at 75% shows "boosted until Thu 17 Dec, 6:00 pm, normally 50%" (in your time zone) and an "End boost" button. The "Plan used this week" note reads "(boosted)". "End boost" restores the page.
- Choosing a 20% cap and "Set cap" moves the cap mark on both meters left of the five-hour fill.

- [ ] **Step 3: Check the phone layout**

Run `resize_window` with `preset: "mobile"`, reload `/preview.html`, then run in the page:

```js
({ overflow: document.documentElement.scrollWidth - window.innerWidth,
   small: [...document.querySelectorAll('button, select, input')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 44 && !e.classList.contains('linkish')).length })
```

Expected: `{ overflow: 0, small: 0 }`.

Take a screenshot:
- The KPIs sit two per row.
- The people table shows Employee, Status, Doing right now and Tokens today, with no sideways scroll.
- The header wraps cleanly.

Then load `/preview.html?paused&releases`. Both banners show, the paused one reading "It paused itself: renew CLAUDE_CODE_OAUTH_TOKEN (or the API credits). Fix that, then resume." Run `resize_window` `preset: "desktop"` when done.

- [ ] **Step 4: Check the sign-in page**

Navigate to `http://localhost:5175/`. The sign-in card shows the email field and "Email me a sign-in link", with no console errors. Don't submit it: the placeholder project doesn't exist. Then stop the server with `preview_stop`.

- [ ] **Step 5: Update the setup-day checklist**

In `docs/company/setup-day-checklist.md`, replace step 13:

```
13. **Point the live `quad` Vercel project at this repository**, and import `dashboard/` as a second project. The dashboard gets only `VITE_SUPABASE_URL` and the anon key of `quad-company`.
    Check: the next push to `main` deploys production, and GitHub shows a "Production" deployment for that commit. `release` relies on that record; without it, releases pause instead of reverting (I9).
```

with:

```
13. **Point the live `quad` Vercel project at this repository**, and import `dashboard/` as a second project:
    - Root Directory `dashboard`, framework Vite. Leave "Include files outside the Root Directory in the Build Step" on: the dashboard reads role titles from `company/roles/` when it builds.
    - Its only environment variables: `VITE_SUPABASE_URL` (`https://$REF.supabase.co`) and `VITE_SUPABASE_ANON_KEY` (the anon or publishable key of `quad-company`, never a secret or service-role key).
    - Give it the same Ignored Build Step as step 11.

    Check:
    - The next push to `main` deploys production, and `gh api "repos/emiliofp1221-rgb/quad/deployments?sha=<that commit>" -q '.[].environment'` lists exactly `Production` for the `quad` project. `release` asks GitHub for `environment=Production`; without that record, releases pause instead of reverting (I9). If Vercel names the environments after each project (for example `Production – quad`), stop: `release` must be taught the new name before the company starts.
    - The dashboard's build log ends with `check-bundle: … no secrets`, and its URL shows the sign-in form.
```

Replace step 20:

```
20. **Keep "Confirm email" on.** Sign in to the dashboard once as the owner and confirm the email.
    Check: in `auth.users`, the owner has `email_confirmed_at` set.
```

with:

```
20. **Keep "Confirm email" on.** In Authentication → URL Configuration, set the Site URL to the dashboard's production URL and add that URL to the Redirect URLs. Then open the dashboard, enter the owner's email, and follow the link in the email (it works on any device).
    Check: in `auth.users`, the owner has `email_confirmed_at` set, and the dashboard shows the control room rather than "Not this account".
```

In step 22, replace probe 3:

```
    3. `curl -s -w '%{http_code}' -X POST "https://$REF.supabase.co/rest/v1/rpc/set_paused" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H 'content-type: application/json' -d '{"p":true}'` is denied, and `settings.paused` is unchanged.
```

with:

```
    3. `curl -s -w '%{http_code}' -X POST "https://$REF.supabase.co/rest/v1/rpc/set_paused" -H "apikey: $ANON" -H "Authorization: Bearer $ANON" -H 'content-type: application/json' -d '{"p":true}'` is denied, and `settings.paused` is unchanged. The same request to `rpc/set_boost` with `-d '{"p_cap":0.75}'` and to `rpc/set_usage_cap` with `-d '{"p_cap":0.9}'` is denied too, and `settings` is unchanged.
```

Replace step 30:

```
30. **Run the dashboard's pause button once**, as the owner.
    Check: `settings.paused` flips both ways.
```

with:

```
30. **Try the dashboard's controls once**, as the owner: "Pause company" and back, then "Boost until the weekly reset" at 75% and "End boost".
    Check: `settings.paused` flips both ways, and `boost_cap` reads `0.75` and then null. On the phone, the dashboard shows the same page.
```

Replace step 31:

```
31. **Set the cap to 20% for the first live week:** `psql "$NOTEBOOK_URL" -c 'update settings set usage_cap = 0.2'`.
    Check: `select usage_cap from settings` prints `0.2`.
```

with:

```
31. **Set the cap to 20% for the first live week** from the dashboard: "Usage cap" 20%, then "Set cap".
    Check: `select usage_cap from settings` prints `0.2`.
```

- [ ] **Step 6: Bring the spec in line**

In `docs/company/2026-12-10-company-design.md` §6, replace:

```
- The owner's account can read everything and can write only `settings.paused`.
```

with:

```
- The owner's account can read everything. Its only writes are four owner-checked functions: `set_paused` (which also clears `paused_reason`), `set_usage_cap` (10–90%), `set_boost` (50–90% until the next weekly reset, as the CLI's `boost`) and `clear_boost`. `usage_report()` sums tokens under the same read rule.
```

In §7, replace:

```
  - the pause button
```

with:

```
  - the controls: pause and resume, the usage cap, and a boost until the weekly reset
  - banners when the company paused itself (`paused_reason`) or releases are paused (`releases_paused`)
- **Names:** role titles, teams and models come from `company/roles/*.md` when the dashboard builds; the notebook keeps only role ids.
```

- [ ] **Step 7: Run everything once more**

Run: `cd company/harness && npm test && npm run typecheck`
Expected: every test passes, with no type errors.

Run: `cd dashboard && npm test && npm run build`
Expected: every test passes, and the build ends with `check-bundle: … no secrets`.

Run: `git status --short`
Expected: nothing to commit besides the two docs. `.claude/launch.json` shows as untracked: leave it out. `dashboard/.env.local` doesn't show, because it is ignored.

- [ ] **Step 8: Commit**

```bash
git add docs/company/setup-day-checklist.md docs/company/2026-12-10-company-design.md
git commit -F - <<'EOF'
Company dashboard: setup-day steps and the spec brought in line

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
```

---

## Hand-off to plan 4 (setup day)

- Run `sql/schema.sql` and `sql/supabase.sql` together as one transaction (step 19). Task 1's functions are part of `supabase.sql`. Supabase's schema-change watcher reloads PostgREST, so the dashboard sees them at once.
- Steps 13, 20, 22, 30 and 31 now cover the dashboard: the Vercel import, the auth redirect URL, the probes for the new functions, the controls, and setting the first week's cap from the page.
- Open risk, checked in step 13: if Vercel names GitHub deployment environments after each project once two projects share the repository, `release`'s `environment=Production` lookup finds nothing, and releases pause (I9) until the engine learns the name.
