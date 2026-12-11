import { describe, it, expect } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pendingMigrations, supabaseSandbox, SANDBOX_PORTS, type Run } from '../src/sandbox-supabase.js';
import { stubSandbox } from './helpers.js';

const M = (name: string, sql = 'select 1;') => ({ name: `supabase/migrations/${name}`, sql });
const MAIN = [M('20260718000001_init.sql', 'create table public.kept (id int);'), M('20260719000002_more.sql')];

describe('pendingMigrations', () => {
  it('keeps only what db push would apply on top of main', () => {
    expect(pendingMigrations(MAIN, [
      M('20270101000000_new.sql'), M('20260719000002_more.sql', 'edited'), M('sub/20270102_nested.sql'),
      M('notes.sql'), M('20270103_upper.SQL'), M('.20270104_hidden.sql'), M('20270105_b.sql'),
    ]).map(f => f.name)).toEqual(['supabase/migrations/20270101000000_new.sql', 'supabase/migrations/20270105_b.sql']);
  });
});

describe('supabaseSandbox', () => {
  /** A fake CLI that records each call and what the project folder held when db start ran. */
  const fakeCli = (fail?: string) => {
    const calls: string[][] = [];
    let project: { config: string; migrations: string[]; dir: string } | undefined;
    const run: Run = async (bin, args, o) => {
      calls.push([bin, ...args, `cwd=${o.cwd}`, `env=${Object.keys(o.env).sort().join(',')}`]);
      const dir = args[args.indexOf('--workdir') + 1];
      if (args[0] === 'db') project = { dir, config: await readFile(join(dir, 'supabase/config.toml'), 'utf8'), migrations: (await readdir(join(dir, 'supabase/migrations'))).sort() };
      if (fail && args.join(' ').startsWith(fail)) throw new Error(`${fail} failed: docker is not running`);
    };
    return { calls, run, project: () => project! };
  };
  const base = (cli: ReturnType<typeof fakeCli>, urls: string[] = []) => ({
    supabaseBin: '/harness/node_modules/.bin/supabase', cwd: '/harness', env: { PATH: '/usr/bin', HOME: '/home/runner' },
    mainMigrations: async () => MAIN, run: cli.run, port: () => 55555,
    connect: async (url: string) => { urls.push(url); const db = await stubSandbox({ empty: true }); return { ...db, end: () => db.close() }; },
  });

  it("builds main's database in a project the harness writes, vets the change on it, then removes it", async () => {
    const cli = fakeCli();
    const urls: string[] = [];
    let beats = 0;
    const vet = supabaseSandbox(base(cli, urls));
    const ok = 'create table notes (id int); alter table notes enable row level security; create policy p on notes for select using (true);';
    expect(await vet([M('20270101000000_notes.sql', ok)], () => { beats++; })).toBeNull();
    const p = cli.project();
    expect(p.migrations).toEqual(['20260718000001_init.sql', '20260719000002_more.sql']);
    expect(p.config).toMatch(/^project_id = "quad-sandbox-[0-9a-f]{8}"\n\n\[db\]\nport = 55555\nmajor_version = 17\n\n\[db\.seed\]\nenabled = false\n$/);
    expect(cli.calls.map(c => c.slice(1, -2).join(' '))).toEqual([
      `db start --workdir ${p.dir}`, `migration up --local --include-all --workdir ${p.dir}`, `stop --no-backup --workdir ${p.dir}`]);
    expect(cli.calls.every(c => c[0] === '/harness/node_modules/.bin/supabase' && c.at(-2) === 'cwd=/harness' && c.at(-1) === 'env=HOME,PATH')).toBe(true);
    expect(urls).toEqual(['postgresql://postgres:postgres@127.0.0.1:55555/postgres']);
    expect(existsSync(p.dir)).toBe(false);
    expect(beats).toBeGreaterThan(0);
  });

  // One run: each builds a PGlite sandbox, and five in one test went past the time limit under load (a known flake that
  // failed Quad's CI on employees' PRs). The range itself is checked on the constant.
  it('picks a port in the range shift.yml closes to the worker', async () => {
    expect(SANDBOX_PORTS).toEqual([55_000, 60_000]);
    const cli = fakeCli();
    const { port: _p, ...noPort } = base(cli);
    await supabaseSandbox(noPort)([M('20270101000000_x.sql', 'select 1;')]);
    const port = Number(/\nport = (\d+)\n/.exec(cli.project().config)![1]);
    expect(port).toBeGreaterThanOrEqual(55_000);
    expect(port).toBeLessThanOrEqual(59_999);
  }, 60_000);

  it('returns the refusal the sandbox gives', async () => {
    const cli = fakeCli();
    expect(await supabaseSandbox(base(cli))([M('20270101000000_x.sql', 'alter table essays drop column body;')]))
      .toMatch(/column body of public\.essays/);
    expect(existsSync(cli.project().dir)).toBe(false);
  });

  it('throws when the sandbox cannot be built, and still stops it and removes the folder', async () => {
    for (const fail of ['db start', 'migration up']) {
      const cli = fakeCli(fail);
      await expect(supabaseSandbox(base(cli))([M('20270101000000_x.sql', 'create table x (a int);')])).rejects.toThrow(/docker is not running/);
      expect(cli.calls.at(-1)!.slice(1, 3)).toEqual(['stop', '--no-backup']);
      expect(existsSync(cli.project().dir)).toBe(false);
    }
    const cli = fakeCli();
    await expect(supabaseSandbox({ ...base(cli), connect: async () => { throw new Error('connection refused'); } })(
      [M('20270101000000_x.sql', 'create table x (a int);')])).rejects.toThrow(/connection refused/);
    expect(cli.calls.at(-1)!.slice(1, 3)).toEqual(['stop', '--no-backup']);
  });

  it('starts nothing when db push would apply nothing new', async () => {
    const cli = fakeCli();
    expect(await supabaseSandbox(base(cli))([M('20260719000002_more.sql', 'drop table kept;'), M('sub/20270101_x.sql', 'drop table kept;')])).toBeNull();
    expect(cli.calls).toEqual([]);
  });

  it("refuses a main migration path it would not write as a plain file", async () => {
    const cli = fakeCli();
    await expect(supabaseSandbox({ ...base(cli), mainMigrations: async () => [M('../evil.sql')] })([M('20270101000000_x.sql', 'select 1;')]))
      .rejects.toThrow(/unexpected migration path/);
    expect(cli.calls.map(c => c[1])).toEqual(['stop']);
  });
});
