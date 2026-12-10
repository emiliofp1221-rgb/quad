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
import { Refusal } from './actions.js';
import { realGitHub, noGitHub } from './github.js';
import { dispatch } from './dispatch.js';
import { runShift } from './shift.js';
import { makeRelease } from './release.js';
import { compactEvents, exportTables } from './nightly.js';
import { enqueue, PRIORITY } from './jobs.js';
import { boostCommand } from './boost.js';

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
      const liveUrl = env.LIVE_URL || '';
      const real = makeRelease({
        sql, gh, cfg, liveUrl,
        applyMigrations: async (dir) => {
          if (!env.QUAD_DB_URL) throw new Error('QUAD_DB_URL is not set, so migrations cannot be applied');
          // The password travels in PGPASSWORD, never in argv. The pinned supabase binary runs with the harness's own
          // package folder as cwd, so a .npmrc or config in the PR is never read next to the secret. No npx.
          const url = new URL(env.QUAD_DB_URL);
          const password = decodeURIComponent(url.password);
          url.password = '';
          const pkg = join(harnessDir, 'company/harness');
          await exec(join(pkg, 'node_modules/.bin/supabase'), ['db', 'push', '--workdir', dir, '--db-url', url.toString(), '--yes'],
            { cwd: pkg, env: { PATH: env.PATH ?? '', HOME: env.HOME ?? '', PGPASSWORD: password }, timeout: 10 * 60_000 });
        },
      });
      // An empty LIVE_URL must not look like a failed deploy and trigger a revert: refuse, and say why.
      const release: typeof real = liveUrl
        ? real
        : async (w, by) => {
          const body = 'LIVE_URL is not set, so the release was refused before anything merged. Set the LIVE_URL variable and try again.';
          await sql.q("insert into messages (work_item, author, kind, body) values ($1,$2,'alert',$3)", [w.id, by, body]);
          throw new Refusal(body);
        };
      const outcome = await runShift({
        sql, gh, cfg, roles, workDir, release, isolateAs, claudeBin: env.CLAUDE_BIN || undefined,
        handbook: await readFile(join(harnessDir, 'company/HANDBOOK.md'), 'utf8'),
        secrets: { oauthToken: env.CLAUDE_CODE_OAUTH_TOKEN, apiKey: env.ANTHROPIC_API_KEY, codeMode: env.CODE_MODE || undefined },
      }, Number(args[0]));
      console.log(`shift for job ${args[0]}: ${outcome}`);
      break;
    }
    case 'nightly':
      // Export first: the workflow pushes the backup before anything is pruned, so compaction never loses data.
      console.log(`exported ${(await exportTables(sql, resolve(args[0] ?? 'backup'))).length} tables`);
      break;
    case 'compact':
      console.log(`compacted ${await compactEvents(sql, new Date())} events`);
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
    case 'boost':
      try {
        console.log(await boostCommand(sql, args, new Date()));
      } catch (e) {
        console.error((e as Error).message);
        process.exitCode = 1;
      }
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
      console.error('usage: company dispatch | shift <job> | nightly <dir> | compact | seed | enqueue <role> [kind] [note] | show [shift] | boost [cap|off]');
      process.exitCode = 1;
  }
} finally {
  await sql.end();
}
