/**
 * Real-layout browser tests (plan 1.2 Task 1). `pnpm -C apps/web e2e` starts
 * demo mode on its own port (never another session's dev server) and runs
 * Chromium at phone and desktop sizes.
 */
import { defineConfig } from '@playwright/test';

const PORT = 5199;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  fullyParallel: true,
  // Each worker drives a whole Chromium that draws on the CPU; the default (50%) pins it at 100%.
  workers: '25%',
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}/`,
    browserName: 'chromium',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'phone', use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 800 } } },
  ],
  webServer: {
    command: `pnpm exec vite --mode demo --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
