import type { Plugin } from 'vite';

/** Words that only the web's own parts have: its sign-in, its player, and what registers the service worker. */
export const WEB_ONLY = ['oauth2.googleapis.com/token', 'code_verifier', 'earmark-auth', 'createMediaElementSource', 'virtual:pwa-register', 'registerSW'];
/** Words that only the Android app's have: Capacitor itself, and the bridge to the native part. */
export const ANDROID_ONLY = ['registerPlugin', 'putHandoff', 'putCover', 'androidBridge'];

/** Which files hold what isn't theirs, as `file: word`. */
export function strayParts(files: Iterable<[name: string, text: string]>, android: boolean): string[] {
  const words = android ? WEB_ONLY : ANDROID_ONLY;
  return [...files].flatMap(([name, text]) => words.filter((w) => text.includes(w)).map((w) => `${name}: ${w}`));
}

/** Plan 3.1: fails a build of the web app that holds a part of the Android app's, and the other way round. */
export function ownParts(android: boolean): Plugin {
  return {
    name: 'bard-own-parts',
    apply: 'build',
    enforce: 'post',
    generateBundle(_, bundle) {
      const text = (f: (typeof bundle)[string]): string => (f.type === 'chunk' ? f.code : typeof f.source === 'string' ? f.source : '');
      // Vite writes a worker also when all that would start it was dropped from the build.
      const chunks = Object.values(bundle).filter((f) => f.type === 'chunk').map(text);
      if (android) {
        for (const name of Object.keys(bundle)) {
          if (/Worker-[^/]*\.js$/.test(name) && !chunks.some((c) => c.includes(name.split('/').at(-1)!))) delete bundle[name];
        }
      }
      const stray = strayParts(Object.entries(bundle).map(([name, f]) => [name, text(f)]), android);
      if (stray.length) this.error(`This build holds parts of the ${android ? 'web' : 'Android'} app:\n${stray.join('\n')}`);
    },
  };
}
