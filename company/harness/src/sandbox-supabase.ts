import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { vetBySandbox, type MigrationFile, type SandboxDb } from './sandbox.js';

/** Production's Postgres major version. Quad's supabase/config.toml records none, so this is Supabase's long-standing
 *  default for hosted projects; change it with production. */
export const PROD_MAJOR_VERSION = 15;
/** The sandbox's ports: shift.yml rejects the worker's connections to this range. */
export const SANDBOX_PORTS = [55_000, 60_000] as const;

/** The names `supabase db push` applies: <version>_<name>.sql directly in supabase/migrations. Anything else it skips. */
const PUSHED = /^supabase\/migrations\/(\d+)_[^/]*\.sql$/;

/** The change's files that db push would apply on top of main: pushable names whose version main does not have. */
export function pendingMigrations(main: MigrationFile[], files: MigrationFile[]): MigrationFile[] {
  const onMain = new Set(main.map(f => PUSHED.exec(f.name)?.[1]).filter(Boolean));
  return files.filter(f => { const v = PUSHED.exec(f.name)?.[1]; return v != null && !onMain.has(v); });
}

export type Run = (bin: string, args: string[], o: { cwd: string; env: Record<string, string>; timeoutMs: number }) => Promise<void>;
export type Connect = (url: string) => Promise<SandboxDb & { end(): Promise<void> }>;

export interface SupabaseSandboxOptions {
  /** The harness's own pinned supabase binary. */
  supabaseBin: string;
  /** Where to run it: the harness package folder. */
  cwd: string;
  /** The whole environment the CLI gets (PATH and HOME; Docker is reached through its default socket). */
  env: Record<string, string>;
  /** main's migrations, from the harness clone. */
  mainMigrations: () => Promise<MigrationFile[]>;
  run?: Run;
  connect?: Connect;
  port?: () => number;
  /** Limit for each supabase command. Default 8 minutes; the release beats meanwhile. */
  timeoutMs?: number;
}

const execRun: Run = (bin, args, o) => new Promise((resolve, reject) => {
  execFile(bin, args, { cwd: o.cwd, env: o.env, timeout: o.timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }, (err, _out, stderr) => {
    if (err) reject(new Error(`supabase ${args.slice(0, 2).join(' ')} failed: ${String(stderr || err.message).slice(-500)}`));
    else resolve();
  });
});

const pgConnect: Connect = async (url) => {
  const sql = postgres(url, { max: 1, prepare: false, connect_timeout: 30, idle_timeout: 0, onnotice: () => {} });
  return {
    query: async (text) => [...(await sql.unsafe(text))] as never,
    exec: async (text) => { await sql.unsafe(text); },
    end: () => sql.end(),
  };
};

/**
 * The production `vetSandbox`: a throwaway local Supabase Postgres built from main's migrations by the harness's own
 * pinned CLI, in a project folder the harness writes (its own config.toml, main's regular top-level .sql files and
 * nothing from the change or the worker's clone). The change's pending migrations are vetted on it by effect, then
 * the containers and their volumes are removed. Anything that goes wrong on the way throws: the release fails closed.
 */
export function supabaseSandbox(o: SupabaseSandboxOptions) {
  const run = o.run ?? execRun;
  const connect = o.connect ?? pgConnect;
  return async (files: MigrationFile[], beat?: () => void): Promise<string | null> => {
    const main = await o.mainMigrations();
    const pending = pendingMigrations(main, files);
    if (!pending.length) return null; // db push would apply nothing
    const dir = await mkdtemp(join(tmpdir(), 'quad-sandbox-'));
    const port = o.port?.() ?? randomInt(...SANDBOX_PORTS);
    const opts = { cwd: o.cwd, env: o.env, timeoutMs: o.timeoutMs ?? 8 * 60_000 };
    const timer = beat ? setInterval(beat, 30_000) : undefined;
    let db: Awaited<ReturnType<Connect>> | undefined;
    try {
      await mkdir(join(dir, 'supabase/migrations'), { recursive: true });
      // A project of its own (name and port), so it never meets a shift's local database; no seed, nothing else started.
      // The port range is the one shift.yml closes to the worker. The Postgres major version is production's.
      await writeFile(join(dir, 'supabase/config.toml'),
        `project_id = "quad-sandbox-${randomBytes(4).toString('hex')}"\n\n[db]\nport = ${port}\nmajor_version = ${PROD_MAJOR_VERSION}\n\n[db.seed]\nenabled = false\n`);
      for (const m of main) {
        const name = /^supabase\/migrations\/([^/]+\.sql)$/.exec(m.name)?.[1];
        if (!name || name.startsWith('.')) throw new Error(`unexpected migration path on main: ${m.name.slice(0, 100)}`);
        await writeFile(join(dir, 'supabase/migrations', name), m.sql, { flag: 'wx' });
      }
      await run(o.supabaseBin, ['db', 'start', '--workdir', dir], opts);
      beat?.();
      // db start applies the project's migrations; migration up applies any it did not, so main is fully there either way.
      await run(o.supabaseBin, ['migration', 'up', '--local', '--include-all', '--workdir', dir], opts);
      beat?.();
      db = await connect(`postgresql://postgres:postgres@127.0.0.1:${port}/postgres`);
      return await vetBySandbox(db, pending);
    } finally {
      clearInterval(timer);
      await db?.end().catch(() => {});
      await run(o.supabaseBin, ['stop', '--no-backup', '--workdir', dir], { ...opts, timeoutMs: 2 * 60_000 }).catch(() => {});
      await rm(dir, { recursive: true, force: true }).catch(() => {});
      beat?.();
    }
  };
}
