import { describe, it, expect } from 'vitest';
import { readdir, mkdtemp, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyMigrations, type ApplyOptions } from '../src/apply.js';

const MAIN = [{ name: 'supabase/migrations/20270101000000_base.sql', sql: 'create table base (id int);' },
  { name: 'supabase/migrations/notes.sql', sql: '-- not a migration db push applies' }];
const NEW = [{ name: 'supabase/migrations/20270201000000_x.sql', sql: 'create table x (id int);' }];

function setup(o: Partial<ApplyOptions> = {}) {
  const log: { args: string[]; env: Record<string, string>; files?: string[] }[] = [];
  const backups: { name: string; text: string }[] = [];
  const opts: ApplyOptions = {
    supabaseBin: '/bin/supabase', cwd: '/harness', dbUrl: 'postgresql://postgres.ref:p%40ss@db.example:5432/postgres',
    env: { PATH: '/usr/bin', HOME: '/home/h' }, now: () => new Date('2027-02-01T10:00:00Z'),
    backup: async (name, gz) => { backups.push({ name, text: gunzipSync(gz).toString() }); },
    run: async (_bin, args, r) => {
      const wd = args[args.indexOf('--workdir') + 1];
      const entry: (typeof log)[number] = { args, env: r.env };
      if (args[1] === 'push') entry.files = (await readdir(join(wd, 'supabase/migrations'))).sort();
      if (args[1] === 'dump') await writeFile(args[args.indexOf('-f') + 1], args.includes('--data-only') ? 'insert into base values (1);' : 'create table base (id int);');
      log.push(entry);
    },
    ...o,
  };
  return { log, backups, opts };
}

describe('applyMigrations (I2)', () => {
  it("dumps public (schema, then data) to the backups repo, then pushes main's migrations plus only the pending file", async () => {
    const { log, backups, opts } = setup();
    await applyMigrations(opts, MAIN, NEW);
    expect(log.map(l => l.args.slice(0, 2).join(' '))).toEqual(['db dump', 'db dump', 'db push']);
    expect(log[1].args).toContain('--data-only');
    expect(log[0].args).toEqual(expect.arrayContaining(['--schema', 'public']));
    expect(log[2].files).toEqual(['20270101000000_base.sql', '20270201000000_x.sql']);
    expect(backups).toEqual([
      { name: 'migrations/2027-02-01T10-00-00-000Z-before-20270201000000-schema.sql.gz', text: 'create table base (id int);' },
      { name: 'migrations/2027-02-01T10-00-00-000Z-before-20270201000000-data.sql.gz', text: 'insert into base values (1);' },
    ]);
  });

  it('keeps the password out of argv: it travels in PGPASSWORD only', async () => {
    const { log, opts } = setup();
    await applyMigrations(opts, MAIN, NEW);
    for (const l of log) {
      expect(l.args.join(' ')).not.toMatch(/p%40ss|p@ss/);
      expect(l.env).toEqual({ PATH: '/usr/bin', HOME: '/home/h', PGPASSWORD: 'p@ss' });
    }
  });

  it('applies nothing when the backup fails or the schema dump is empty (fails closed)', async () => {
    const a = setup({ backup: async () => { throw new Error('GitHub 503'); } });
    await expect(applyMigrations(a.opts, MAIN, NEW)).rejects.toThrow(/GitHub 503/);
    expect(a.log.some(l => l.args[1] === 'push')).toBe(false);
    const b = setup();
    const run = b.opts.run!;
    b.opts.run = async (bin, args, r) => { await run(bin, args, r); if (args[1] === 'dump') await writeFile(args[args.indexOf('-f') + 1], ''); };
    await expect(applyMigrations(b.opts, MAIN, NEW)).rejects.toThrow(/schema dump is empty/);
    expect(b.log.some(l => l.args[1] === 'push')).toBe(false);
  });

  it('does nothing without pending files, refuses a pending name db push would skip, and cleans up', async () => {
    const tmp = await mkdtemp(join(tmpdir(), 'apply-'));
    const { log, opts } = setup({ tmp });
    await applyMigrations(opts, MAIN, []);
    expect(log).toEqual([]);
    await expect(applyMigrations(opts, MAIN, [{ name: 'supabase/migrations/x.sql', sql: '' }])).rejects.toThrow(/not a migration/);
    await applyMigrations(opts, MAIN, NEW);
    expect(await readdir(tmp)).toEqual([]);
  });

  it('refuses a pending file named like one on main instead of overwriting it', async () => {
    const { opts } = setup();
    await expect(applyMigrations(opts, MAIN, [{ name: MAIN[0].name, sql: 'drop table base;' }])).rejects.toThrow(/EEXIST/);
  });
});
