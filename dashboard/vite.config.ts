import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { parseRoleFront } from './src/roleFront.ts';

const ROLES_DIR = fileURLToPath(new URL('../company/roles/', import.meta.url));

/** `virtual:roles`: [id, {title, team, model}] for each company/roles/*.md. The prompts themselves never enter the bundle. */
function roles() {
  const id = '\0virtual:roles';
  return {
    name: 'quad-roles',
    resolveId: (s: string) => (s === 'virtual:roles' ? id : undefined),
    load(this: { addWatchFile(f: string): void }, s: string) {
      if (s !== id) return undefined;
      const out = readdirSync(ROLES_DIR).filter(f => f.endsWith('.md')).sort().flatMap(f => {
        this.addWatchFile(ROLES_DIR + f);
        const r = parseRoleFront(readFileSync(ROLES_DIR + f, 'utf8'));
        return r ? [[r.id, { title: r.title, team: r.team, model: r.model }]] : [];
      });
      return `export default ${JSON.stringify(out)};`;
    },
  };
}

export default defineConfig({
  plugins: [react(), roles()],
  test: { include: ['test/**/*.test.{ts,tsx}'] },
});
