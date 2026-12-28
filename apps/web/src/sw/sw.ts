/// <reference lib="webworker" />
/**
 * Service worker (plan Task 11, Addendum A10).
 *
 * Precaches the app shell and proxies audio:
 *   - `<base>stream/<fileId>?ext=…&size=…` → Drive, with Range forwarding and one
 *     forced token refresh on 401 (Review Focus 1).
 *   - `<base>local/<bookId>/<fileId>?ext=…` → OPFS blobs written by WebDownloads
 *     (Task 14) under `books/<bookId>/<fileId>` (see `opfsPaths.ts`).
 *
 * Tokens come from the same DOM-free `TokenStore`/`getValidAccessToken` the page
 * uses, so the SW can keep streaming when the tab's in-memory token goes stale.
 *   - `<base>fonts/…` (plan 4.2): the reader's fonts, kept once one was used, so
 *     that nobody loads a font they never chose.
 * Everything else falls through to the precache.
 */
import { clientsClaim } from 'workbox-core';
import { precacheAndRoute } from 'workbox-precaching';
import { getValidAccessToken } from '../platform/web/auth';
import { TokenStore } from '../platform/web/tokenStore';
import { dropOldFonts, handleFont, isFont } from './fonts';
import { handleStream, isProxiedRequest } from './streamProxy';
import { openLocalBlob, opfsRoot } from '../platform/web/opfsPaths';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<string | { url: string; revision: string | null }>;
};

self.addEventListener('install', () => {
  void self.skipWaiting();
});

clientsClaim();
self.addEventListener('activate', (event) => event.waitUntil(dropOldFonts(caches).catch(() => {})));

precacheAndRoute(self.__WB_MANIFEST);

const tokenStore = new TokenStore();

/**
 * OPFS read for downloaded parts, through the same path helper the
 * downloader uses (`books/<bookId>/<fileId>`, plan 1.1 Task 5 #5).
 */
async function openLocalFile(bookId: string, fileId: string): Promise<Blob | null> {
  try {
    return await openLocalBlob(await opfsRoot(), bookId, fileId);
  } catch {
    return null;
  }
}

self.addEventListener('fetch', (event: FetchEvent) => {
  // The registration scope is the app's base path (e.g. `/bard/`).
  const base = new URL(self.registration.scope).pathname;
  const url = new URL(event.request.url);
  if (isFont(url, self.location.origin, base)) return void event.respondWith(handleFont(event.request, caches, fetch));
  if (!isProxiedRequest(url, self.location.origin, base)) return;
  event.respondWith(
    handleStream(event.request, {
      getToken: (force?: boolean) => getValidAccessToken(tokenStore, fetch, force),
      fetch,
      openLocal: openLocalFile,
    }).catch(() => new Response(null, { status: 502 })),
  );
});