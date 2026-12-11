import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // src/roles.ts reads company/roles/*.md at build time; the dev server may serve only that folder outside dashboard/.
  server: { fs: { allow: ['.', '../company/roles'] } },
  test: { include: ['test/**/*.test.{ts,tsx}'] },
});
