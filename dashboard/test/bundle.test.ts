import { describe, it, expect, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findSecrets } from '../scripts/check-bundle';

const dashboard = fileURLToPath(new URL('..', import.meta.url));
const rolesDir = fileURLToPath(new URL('../../company/roles/', import.meta.url));
const anon = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ iss: 'supabase', role: 'anon' })).toString('base64url')}.c2lnbmF0dXJl`;

const out = mkdtempSync(join(tmpdir(), 'dash-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('the shipped bundle', () => {
  it('built with real-shaped settings, holds the role names but no role prompts and no secrets', () => {
    execFileSync(process.execPath, [join(dashboard, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir', '--logLevel', 'silent'], {
      cwd: dashboard, env: { ...process.env, VITE_SUPABASE_URL: 'https://abcdefghij.supabase.co', VITE_SUPABASE_ANON_KEY: anon },
    });
    const text = (readdirSync(out, { recursive: true }) as string[]).filter(f => /\.(js|css|html)$/.test(f))
      .map(f => readFileSync(join(out, f), 'utf8')).join('\n');
    expect(text).toContain('abcdefghij.supabase.co'); // the real App is in the bundle, not a tree-shaken stub
    expect(text).toContain('Security reviewer');
    expect(findSecrets(text)).toEqual([]);
    for (const f of readdirSync(rolesDir).filter(f => f.endsWith('.md'))) {
      const body = readFileSync(join(rolesDir, f), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '');
      const line = body.split('\n').find(l => l.trim().length > 40)!;
      expect(text, f).not.toContain(line.trim().slice(0, 60));
    }
  }, 60_000);
});
