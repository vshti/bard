import type { Plugin } from 'vite';

/**
 * What Bard's page may load and run (plan 4.2 Task 1). Pages of books are shown
 * in frames made from blobs, and those take this policy over: it holds even if
 * something in a book got past `core/reading/clean.ts`.
 *
 * The sign-in goes to Google as a whole page, so it needs no entry.
 */
export const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  // Svelte sets styles on elements; book pages bring theirs as blobs.
  "style-src 'self' 'unsafe-inline' blob:",
  "font-src 'self' blob: data:",
  // Covers found on the web: Open Library sends them on to the Internet Archive. Words: Wiktionary and Wikipedia. Hardcover: `api.` answers, `assets.` has the pictures.
  "img-src 'self' blob: data: https://covers.openlibrary.org https://archive.org https://*.archive.org https://upload.wikimedia.org https://thumb.wikimedia.org https://*.hardcover.app",
  "media-src 'self' blob:",
  "connect-src 'self' blob: data: https://www.googleapis.com https://oauth2.googleapis.com https://openlibrary.org https://covers.openlibrary.org https://archive.org https://*.archive.org https://en.wiktionary.org https://*.wikipedia.org https://api.hardcover.app https://generativelanguage.googleapis.com https://api.anthropic.com",
  'frame-src blob:',
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

/** Plan 2.1: the Windows app's page also asks its Rust part, and plays what that brings. `demo`: with the fake Drive. */
export function windowsPolicy(demo: boolean): string {
  return POLICY.replace("connect-src 'self'", `connect-src 'self' ipc: http://ipc.localhost https://ipc.localhost${demo ? ' http://127.0.0.1:5190' : ''}`)
    .replace("media-src 'self'", "media-src 'self' https://bard.localhost");
}

/** Puts the policy first in the head of the built page. The dev server puts scripts into the page, so it has none. */
export function contentPolicy(policy: string | null): Plugin {
  return {
    name: 'bard-content-policy',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => (policy ? [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content: policy }, injectTo: 'head-prepend' }] : []),
    },
  };
}
