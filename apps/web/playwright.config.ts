/**
 * Real-layout browser tests (plan 1.2 Task 1). `pnpm -C apps/web e2e` starts
 * demo mode on its own port (never another session's dev server) and runs
 * Chromium at phone and desktop sizes. The screens of the Android app run in
 * a mode and on a port of their own (plan 3.1 Task 11).
 */
import { defineConfig } from '@playwright/test';

const PORT = 5199;
const ANDROID_PORT = 5198;
const ANDROID = /android\.spec\.ts$/;

const server = (mode: string, port: number) => ({
  command: `pnpm exec vite --mode ${mode} --port ${port} --strictPort`,
  url: `http://localhost:${port}/`,
  reuseExistingServer: false,
  timeout: 60_000,
});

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
    { name: 'phone', testIgnore: ANDROID, use: { viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'desktop', testIgnore: ANDROID, use: { viewport: { width: 1280, height: 800 } } },
    // As large as the page is on the emulator, between Android's bars.
    {
      name: 'android',
      testMatch: ANDROID,
      use: { baseURL: `http://localhost:${ANDROID_PORT}/`, viewport: { width: 411, height: 840 }, hasTouch: true },
    },
  ],
  webServer: [server('demo', PORT), server('android-demo', ANDROID_PORT)],
});
