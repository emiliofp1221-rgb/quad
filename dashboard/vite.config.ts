import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { parseRoleFront } from './src/roleFront.ts';

const ROLES_DIR = fileURLToPath(new URL('../company/roles/', import.meta.url));

/**
 * `virtual:roles`: [id, facts] for each company/roles/*.md: title, team, model, headcount, limits, routines and checks,
 * all from the frontmatter. The job descriptions themselves never enter the bundle; the profile page fetches them.
 */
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
        if (!r) return [];
        const { id: rid, ...facts } = r;
        return [[rid, facts]];
      });
      return `export default ${JSON.stringify(out)};`;
    },
  };
}

export default defineConfig({
  plugins: [react(), roles()],
  test: { include: ['test/**/*.test.{ts,tsx}'] },
});
