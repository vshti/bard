/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { svelteTesting } from '@testing-library/svelte/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { markdownHtml } from './build/markdown';
import { contentPolicy, POLICY, windowsPolicy } from './build/contentPolicy';
import { ownParts } from './build/ownParts';
import { FAKE_DRIVE_SERVER, fakeDriveServer } from './build/fakeDriveServer';

/**
 * The dev server knows no type for .m4b and sends an empty one, which Safari
 * refuses to play. Dev and demo only; the build is not affected.
 */
function m4bType(): Plugin {
  return {
    name: 'bard-m4b-type',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split('?')[0]?.endsWith('.m4b')) res.setHeader('Content-Type', 'audio/mp4');
        next();
      });
    },
  };
}

/** The Android app's screens: normal, and the demo app's. */
const isAndroid = (mode: string): boolean => mode === 'android' || mode === 'android-demo';

/** The Windows app's screens: normal, and the demo app's (plan 2.1). */
const isWindows = (mode: string): boolean => mode === 'windows' || mode === 'windows-demo';

/** The Android app's page lies under Android's own bars, so its colours reach the edges of the screen. */
const underBars = (): Plugin => ({
  name: 'bard-under-bars',
  transformIndexHtml: (html) => html.replace('initial-scale=1.0', 'initial-scale=1.0, viewport-fit=cover'),
});

/** Plan 2.3: the Windows app draws its own title bar over the page, and the screens leave room for it as for Android's bars. */
const underTitleBar = (): Plugin => ({
  name: 'bard-under-title-bar',
  enforce: 'pre',
  transform: (code, id) =>
    /\.(css|svelte)$/.test(id) && code.includes('safe-area-inset-top') ? { code: code.replace(/env\(safe-area-inset-top(, 0px)?\)/g, 'var(--title-bar, 0px)'), map: null } : null,
});

export default defineConfig(({ mode }) => ({
  base: process.env.GITHUB_PAGES && !isAndroid(mode) && !isWindows(mode) ? '/bard/' : '/',
  // `--mode fake-drive` is only the fake Drive for the emulator, on this PC only.
  // The e2e suite runs both kinds side by side, and each prepares other dependencies. The Android platform is loaded
  // late, and a dependency that is found then reloads the page.
  ...(isAndroid(mode) ? { cacheDir: 'node_modules/.vite-android', optimizeDeps: { include: ['@capacitor/core'] } } : {}),
  server: mode === 'fake-drive' ? FAKE_DRIVE_SERVER : {},
  plugins: [
    mode === 'fake-drive' && fakeDriveServer(),
    // Plan 1.2 Task 13 (M12): the setup guide is converted to HTML at build time.
    markdownHtml(),
    m4bType(),
    isAndroid(mode) && underBars(),
    isWindows(mode) && underTitleBar(),
    ownParts(isAndroid(mode) ? 'android' : isWindows(mode) ? 'windows' : 'web'),
    contentPolicy(isAndroid(mode) ? null : isWindows(mode) ? windowsPolicy(mode === 'windows-demo') : POLICY),
    svelte(),
    svelteTesting(),
    // Plan Task 11 / Addendum A10: hand-written service worker at src/sw/sw.ts.
    // Plan Task 17: PWA manifest — immersive dark colors, standalone display.
    VitePWA({
      // The Android and Windows apps carry their own files and read Drive natively: no service worker.
      disable: isAndroid(mode) || isWindows(mode) || mode === 'fake-drive',
      strategies: 'injectManifest',
      srcDir: 'src/sw',
      filename: 'sw.ts',
      // Demo mode plays static files and has no Google behind it: no SW (plan 1.2 Task 1).
      devOptions: { enabled: mode !== 'demo', type: 'module' },
      manifest: {
        name: 'Bard',
        short_name: 'Bard',
        description: 'Audiobooks from your own Google Drive.',
        display: 'standalone',
        background_color: '#0b0b0d',
        theme_color: '#0b0b0d',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
          { src: 'icons/apple-touch-icon-180.png', sizes: '180x180', type: 'image/png' },
        ],
      },
    }),
  ],
  test: {
    // Addendum A1: default to node; jsdom only per file via
    // `// @vitest-environment jsdom` (tests/ui/**, player, effects).
    environment: 'node',
    // Half the logical CPUs: the default (all but one) pins the CPU at 100% and is no faster.
    maxWorkers: '50%',
    minWorkers: 1,
    include: ['tests/**/*.test.ts'],
    // Playwright owns tests/e2e (*.spec.ts).
    exclude: ['tests/e2e/**', 'node_modules/**'],
    setupFiles: ['tests/setup-dom.ts'],
  },
}));
