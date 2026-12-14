import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  // The suite drives the live Supabase backend; one retry absorbs transient
  // network/latency flake without hiding real failures (retries are reported).
  retries: 1,
  // Fills schools_catalog from the CSV when, and only when, it is empty (a
  // fresh local Supabase). Never clears or rewrites existing rows. Skips with a
  // printed reason when there is no URL / service-role key.
  globalSetup: './tests/global-setup.ts',
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5199',
    viewport: { width: 1360, height: 850 },
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npx vite --port 5199 --strictPort',
    url: 'http://localhost:5199',
    reuseExistingServer: true,
    timeout: 30_000,
  },
})
