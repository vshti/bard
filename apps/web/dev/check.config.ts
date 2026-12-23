import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

/** The check screen of the Android app. Goes into debug builds only (`apps/android/app/src/debug`). */
export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: false,
  build: {
    outDir: fileURLToPath(new URL('../../android/app/src/debug/assets/public', import.meta.url)),
    emptyOutDir: true,
    assetsDir: 'check',
    rollupOptions: { input: fileURLToPath(new URL('./check.html', import.meta.url)) },
  },
});
