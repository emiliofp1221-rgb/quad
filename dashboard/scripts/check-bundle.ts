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
