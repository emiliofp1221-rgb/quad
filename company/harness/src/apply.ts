import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import type { MigrationFile } from './sandbox.js';

export type Run = (bin: string, args: string[], o: { cwd: string; env: Record<string, string>; timeoutMs: number }) => Promise<void>;

const run: Run = (bin, args, o) => new Promise((resolve, reject) => {
  execFile(bin, args, { cwd: o.cwd, env: o.env, timeout: o.timeoutMs, maxBuffer: 16 * 1024 * 1024 },
    (e, _out, err) => (e ? reject(new Error(`${basename(bin)} ${args.slice(0, 2).join(' ')} failed: ${String(err || e).slice(0, 500)}`)) : resolve()));
});

export interface ApplyOptions {
  /** The harness's own pinned supabase binary, and the folder to run it in (the harness package). */
  supabaseBin: string; cwd: string;
  /** The production database URL, with its password. The password reaches the CLI only through PGPASSWORD. */
  dbUrl: string;
  env: { PATH: string; HOME: string };
  /** Stores the pre-migration dump (gzipped) off the runner. Throwing stops the release before anything is applied. */
  backup: (name: string, gz: Buffer) => Promise<void>;
  now?: () => Date;
  run?: Run;
  tmp?: string;
}

/** The files db push may apply: <version>_<name>.sql. */
const PUSHABLE = /^supabase\/migrations\/\d+_[^/]*\.sql$/;

/**
 * Applies a change's pending migrations to production (I2):
 * 1. The push folder is main's migrations plus only the change's pending files, as in the sandbox, so a PR branched
 *    before another migration was released still pushes cleanly. Nothing from the PR's own supabase/ folder (its
 *    config.toml, .env or seed) is used: the harness writes the config.
 * 2. Before anything is applied, `public` is dumped (schema, then data) and stored in the backups repository: the only
 *    way back from a bad but additive migration. If the dump or the upload fails, nothing is applied.
 * 3. `supabase db push` applies the pending files.
 */
export async function applyMigrations(o: ApplyOptions, main: MigrationFile[], pending: MigrationFile[]): Promise<void> {
  if (!pending.length) return;
  for (const f of pending) if (!PUSHABLE.test(f.name)) throw new Error(`${f.name} is not a migration db push applies`);
  main = main.filter(f => PUSHABLE.test(f.name)); // anything else on main db push skips anyway
  const r = o.run ?? run;
  const url = new URL(o.dbUrl);
  const password = decodeURIComponent(url.password);
  url.password = '';
  const env = { PATH: o.env.PATH, HOME: o.env.HOME, PGPASSWORD: password };
  const proj = await mkdtemp(join(o.tmp ?? tmpdir(), 'quad-db-push-'));
  try {
    await mkdir(join(proj, 'supabase/migrations'), { recursive: true });
    await writeFile(join(proj, 'supabase/config.toml'), 'project_id = "quad-release"\n');
    for (const f of [...main, ...pending]) await writeFile(join(proj, f.name), f.sql, { flag: 'wx' });

    const stamp = (o.now?.() ?? new Date()).toISOString().replace(/[:.]/g, '-');
    const version = /\/(\d+)_/.exec(pending[0].name)![1];
    for (const part of ['schema', 'data'] as const) {
      const out = join(proj, `${part}.sql`);
      await r(o.supabaseBin, ['db', 'dump', '--workdir', proj, '--db-url', url.toString(), '--schema', 'public',
        ...(part === 'data' ? ['--data-only'] : []), '-f', out], { cwd: o.cwd, env, timeoutMs: 10 * 60_000 });
      const text = await readFile(out);
      if (part === 'schema' && !text.length) throw new Error('the schema dump is empty, so nothing was applied');
      await o.backup(`migrations/${stamp}-before-${version}-${part}.sql.gz`, gzipSync(text));
    }

    await r(o.supabaseBin, ['db', 'push', '--workdir', proj, '--db-url', url.toString(), '--yes'],
      { cwd: o.cwd, env, timeoutMs: 10 * 60_000 });
  } finally {
    await rm(proj, { recursive: true, force: true });
  }
}
