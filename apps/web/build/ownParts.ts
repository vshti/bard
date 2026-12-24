import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

/** Words that only the web's own parts have: its sign-in, its player, and the address of its service worker. */
export const WEB_ONLY = ['oauth2.googleapis.com/token', 'code_verifier', 'earmark-auth', 'createMediaElementSource', '/sw.js'];
/** Words that only the Android app's have: Capacitor itself, and the bridge to the native part. */
export const ANDROID_ONLY = ['registerPlugin', 'putHandoff', 'putCover', 'androidBridge'];

/** Which files of a finished build hold what isn't theirs, as `file: word`. */
export function strayParts(dir: string, android: boolean): string[] {
  const words = android ? WEB_ONLY : ANDROID_ONLY;
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).flatMap((f) => {
    const path = join(f.parentPath, f.name);
    const bytes = readFileSync(path);
    const name = path.slice(join(dir, '/').length).replaceAll('\\', '/');
    return words.filter((w) => bytes.includes(w)).map((w) => `${name}: ${w}`);
  });
}

/** Plan 3.1: fails a build of the web app that holds a part of the Android app's, and the other way round. */
export function ownParts(android: boolean): Plugin {
  let dir: string | null = null;
  return {
    name: 'bard-own-parts',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      if (!android) return;
      // Vite writes a worker also when all that would start it was dropped from the build.
      const chunks = Object.values(bundle).flatMap((f) => (f.type === 'chunk' ? f.code : []));
      for (const name of Object.keys(bundle)) {
        if (/Worker-[^/]*\.js$/.test(name) && !chunks.some((c) => c.includes(name.split('/').at(-1)!))) delete bundle[name];
      }
    },
    writeBundle(options) {
      dir = options.dir ?? null;
    },
    closeBundle: {
      // After the service worker, which is built last and on its own.
      order: 'post',
      sequential: true,
      handler() {
        if (dir === null) return; // the build has failed already
        const stray = strayParts(dir, android);
        if (stray.length) this.error(`This build holds parts of the ${android ? 'web' : 'Android'} app:\n${stray.join('\n')}`);
      },
    },
  };
}
