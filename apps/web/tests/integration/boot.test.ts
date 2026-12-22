// @vitest-environment jsdom
/**
 * Plan 1.1 Task 0 — integration boot test.
 *
 * Boots the real app graph (`startAppWith` → `bootstrap` → stores) against
 * `FakeDrive` and asserts the wiring end to end: a signed-out boot is inert,
 * a signed-in boot scans the fixture library into the stores, the OAuth
 * callback is exchanged during boot, `signIn()` redirects through the
 * injected navigator, and `openBook` loads the chosen book into the player.
 *
 * Scope: `signIn()` emits the full-URI scope pair (plan 1.1 Task 1); the
 * sign-in test asserts it through `drive.checkAuthUrl()`.
 */
import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { TokenStore } from '../../src/platform/web/tokenStore';
import {
  authState,
  signInError,
  controllerState,
  getAppContext,
  indexEntries,
  library,
  resetAppContext,
  startApp,
  streamingAvailable,
  StreamingUnavailableError,
} from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { FakeDrive } from './fakeDrive';
import { bootTestApp, freshIndexedDB } from './harness';

const CREDS = { clientId: 'test-client', clientSecret: 'test-secret' };
const TOKENS = {
  accessToken: 'seeded-access',
  expiresAt: Date.now() + 3_600_000,
  refreshToken: 'seeded-refresh',
};

// Classification of the fixture tree (§8 rules 1–5 + the book-folder rule):
// loose root files are books; every m4b is its own book; single-audio folders
// collapse to their one file; multi-book folders become series.
const BOOK_IDS = [
  'f-alloy',
  'f-dcc-01',
  'f-dcc-02',
  'f-dcc-03',
  'f-final-empire',
  'f-tress',
  'f-tww',
  'f-wok-file',
];
const SERIES_IDS = ['f-dcc', 'f-era2', 'f-mistborn', 'f-stormlight'];

/** Boots signed-in and scans the fixture library into the stores. */
async function bootScanned() {
  const drive = new FakeDrive();
  const app = await bootTestApp({ drive, credentials: CREDS, tokens: { ...TOKENS } });
  expect(get(authState)).toBe('signed-in');
  // First run has no root yet (A14); setting one triggers the scan.
  await app.ctx.setRootId(ids.root);
  expect(await app.ctx.refreshLibrary()).toBe(true);
  return { drive, ...app };
}

it('boots signed-out: empty library, no Drive calls', async () => {
  const drive = new FakeDrive();
  const { ctx } = await bootTestApp({ drive });
  expect(get(authState)).toBe('no-credentials');
  expect(get(library).rootId).toBe('');
  // The controller exists from boot, holding its idle snapshot: no book is
  // loaded and nothing is playing. (It is not null — the store is populated
  // by the controller subscription during bootstrap.)
  const controller = get(controllerState);
  expect(controller?.bookId).toBeNull();
  expect(controller?.playing).toBe(false);
  expect(ctx.getRootId()).toBeNull();
  // Nothing touches Drive without a token: even the settings load fails at
  // the token step first and falls back to defaults.
  expect(drive.requests).toHaveLength(0);
});

it('boots signed-in and scans the fixture library into the stores', async () => {
  const { ctx } = await bootScanned();
  const lib = get(library);
  expect(lib.rootId).toBe(ids.root);
  expect(Object.keys(lib.books).sort()).toEqual(BOOK_IDS);
  expect(Object.keys(lib.series).sort()).toEqual(SERIES_IDS);
  // notes/ has no audio — excluded from the library (rule 5).
  expect(lib.books['f-notes']).toBeUndefined();
  // Loose root files are their own books (rule 2), as is every m4b (rule 1);
  // the single-audio "Way of Kings" folder collapses to its one file book.
  expect(lib.books['f-tww']?.kind).toBe('file');
  expect(lib.books['f-tww']?.parts).toHaveLength(1);
  expect(lib.books['f-wok']).toBeUndefined();
  expect(lib.books['f-wok-file']?.kind).toBe('file');
  expect(lib.books['f-wok-file']?.parts).toHaveLength(1);
  // Multi-file folders: the mp3 folder is one folder book (rule 3); the
  // m4b folder becomes a series of file books.
  expect(lib.books['f-final-empire']?.kind).toBe('folder');
  expect(lib.books['f-final-empire']?.parts).toHaveLength(21);
  expect(lib.books['f-alloy']?.kind).toBe('folder');
  expect(lib.books['f-alloy']?.parts).toHaveLength(7);
  expect(lib.books['f-dcc-01']?.kind).toBe('file');
  expect(lib.books['f-dcc-01']?.seriesId).toBe('f-dcc');
  expect(lib.books['f-dcc-01']?.seriesIndex).toBe(1);
  expect(lib.books['f-dcc-02']?.seriesIndex).toBe(2);
  expect(lib.books['f-dcc-03']?.seriesIndex).toBe(3);
  // Alloy carries its sidecars through to the book.
  expect(lib.books['f-alloy']?.sidecars).toEqual({
    metadataJson: 'f-alloy-meta',
    opf: 'f-alloy-opf',
    cover: 'f-alloy-cover',
  });
  // Series membership follows the folders that produced them.
  expect(lib.series['f-dcc']?.bookIds).toEqual(['f-dcc-01', 'f-dcc-02', 'f-dcc-03']);
  expect(lib.series['f-mistborn']?.bookIds).toEqual(['f-final-empire']);
  expect(lib.series['f-era2']?.bookIds).toEqual(['f-alloy']);
  expect(lib.series['f-stormlight']?.bookIds).toEqual(['f-wok-file']);
  // Top level: the four series, then the two loose books, in sort order.
  expect(lib.top).toEqual([
    { type: 'series', id: 'f-era2' },
    { type: 'series', id: 'f-dcc' },
    { type: 'series', id: 'f-mistborn' },
    { type: 'series', id: 'f-stormlight' },
    { type: 'book', id: 'f-tww' },
    { type: 'book', id: 'f-tress' },
  ]);
  // Cover probing runs after the scan: real mp3 bytes probe to a real
  // duration; the sizeless m4b falls back to the A6 bitrate estimate and is
  // flagged as estimated.
  await vi.waitFor(() => expect(Object.keys(get(indexEntries))).toHaveLength(8), {
    timeout: 10_000,
  });
  const entries = get(indexEntries);
  expect(entries['f-tww']?.parts[0]?.durationMs).toBe(209);
  expect(entries['f-tww']?.durationEstimated).toBeUndefined();
  expect(entries['f-tress']?.parts[0]?.durationMs).toBe(100_000_000);
  expect(entries['f-tress']?.durationEstimated).toBe(true);
  expect(getAppContext()).toBe(ctx);
});

it('exchanges the OAuth code during boot and lands signed-in', async () => {
  const drive = new FakeDrive();
  // completeSignIn requires both halves of the PKCE handshake in sessionStorage.
  sessionStorage.setItem('earmark-oauth-state', 'state-123');
  sessionStorage.setItem('earmark-pkce-verifier', 'verifier-123');
  history.replaceState(null, '', '/?code=stale-code&state=stale');
  const { ctx } = await bootTestApp({
    drive,
    credentials: CREDS,
    callbackUrl: 'https://app.example/cb?code=auth-code-1&state=state-123',
  });
  expect(get(authState)).toBe('signed-in');
  const tokens = await new TokenStore().getTokens();
  expect(tokens?.accessToken).toMatch(/^fake-access-/);
  expect(tokens?.refreshToken).toMatch(/^fake-refresh-/);
  // The address bar is cleaned after the exchange.
  expect(location.search).toBe('');
  // Exactly one token grant happened, against the fake token endpoint.
  expect(drive.requests.filter((r) => r.url.includes('/token'))).toHaveLength(1);
  expect(getAppContext()).toBe(ctx);
});

it('stays signed out when the callback state does not match', async () => {
  const drive = new FakeDrive();
  sessionStorage.setItem('earmark-oauth-state', 'expected-state');
  sessionStorage.setItem('earmark-pkce-verifier', 'verifier-456');
  const { ctx } = await bootTestApp({
    drive,
    credentials: CREDS,
    callbackUrl: 'https://app.example/cb?code=auth-code-2&state=WRONG',
  });
  // Credentials exist but no tokens landed → signed-out, not signed-in.
  expect(get(authState)).toBe('signed-out');
  expect(await new TokenStore().getTokens()).toBeUndefined();
  expect(drive.requests.filter((r) => r.url.includes('/token'))).toHaveLength(0);
  expect(getAppContext()).toBe(ctx);
});

it('a failed code exchange shows a sign-in error on step 2', async () => {
  // Plan 1.2 Task 13 (owner report): the error used to be swallowed.
  const drive = new FakeDrive();
  drive.tokenError = 'invalid_client';
  sessionStorage.setItem('earmark-oauth-state', 'state-9');
  sessionStorage.setItem('earmark-pkce-verifier', 'verifier-9');
  await bootTestApp({ drive, credentials: CREDS, callbackUrl: 'https://app.example/cb?code=auth-code-9&state=state-9' });
  expect(get(authState)).toBe('signed-out');
  const err = get(signInError);
  expect(err?.message).toBe("Google didn't accept this Client ID or secret. Check them in step 1.");
  expect(err?.detail).toContain('invalid_client');
  expect(err?.detail).not.toContain('auth-code-9');
  expect(err?.detail).not.toContain(CREDS.clientSecret);
});

it('signIn() redirects through the injected navigator with a PKCE challenge', async () => {
  const drive = new FakeDrive();
  const { ctx, navUrls } = await bootTestApp({ drive, credentials: CREDS });
  await ctx.auth.signIn();
  expect(navUrls).toHaveLength(1);
  const url = new URL(navUrls[0]);
  expect(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
  expect(url.searchParams.get('client_id')).toBe('test-client');
  expect(url.searchParams.get('response_type')).toBe('code');
  expect(url.searchParams.get('access_type')).toBe('offline');
  expect(url.searchParams.get('prompt')).toBe('consent');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('code_challenge')).toBeTruthy();
  expect(url.searchParams.get('state')).toBeTruthy();
  // The verifier stays in sessionStorage — never in the URL (Global Constraint).
  expect(sessionStorage.getItem('earmark-pkce-verifier')).toBeTruthy();
  // Task 1: the scope is the exact full-URI pair Google requires.
  drive.checkAuthUrl(navUrls[0]);
});

it('openBook loads the chosen book into the player', async () => {
  const { ctx, player } = await bootScanned();
  const book = get(library).books['f-tress'];
  expect(book).toBeDefined();
  const result = await ctx.openBook(book!);
  // No stored progress anywhere → open reports "none" and seeks to 0.
  expect(result.kind).toBe('none');
  expect(player.loaded).toBeTruthy();
  expect(player.loaded!.sources.map((s) => s.fileId)).toEqual(book!.parts.map((p) => p.fileId));
  expect(get(controllerState)).toBeTruthy();
});

it('startApp() boots the same graph through the location fallback', async () => {
  // The production entry point: no deps, `?code=` in the real location,
  // global fetch stubbed to the fake Drive.
  resetAppContext();
  freshIndexedDB();
  const drive = new FakeDrive();
  await new TokenStore().setCredentials(CREDS);
  sessionStorage.setItem('earmark-oauth-state', 'loc-state');
  sessionStorage.setItem('earmark-pkce-verifier', 'verifier-loc');
  vi.stubGlobal('fetch', drive.fetch);
  history.replaceState(null, '', '/?code=loc-code&state=loc-state');
  const ctx = await startApp();
  expect(get(authState)).toBe('signed-in');
  expect(await new TokenStore().getTokens()).toBeTruthy();
  expect(location.search).toBe('');
  expect(getAppContext()).toBe(ctx);
});
it('reloading result skips the code exchange', async () => {
  // Plan 1.2 Task 14 (m3): the page is about to reload for the SW; exchanging
  // the code now would spend it, and the reloaded page's exchange would fail.
  const drive = new FakeDrive();
  sessionStorage.setItem('earmark-oauth-state', 'state-7');
  sessionStorage.setItem('earmark-pkce-verifier', 'verifier-7');
  await bootTestApp({
    drive,
    credentials: CREDS,
    callbackUrl: 'https://app.example/cb?code=auth-code-7&state=state-7',
    awaitReady: async () => 'reloading',
  });
  expect(drive.requests.some((r) => r.url.includes('oauth2.googleapis.com/token'))).toBe(false);
  expect(get(signInError)).toBeNull();
  // The verifier is still there for the reloaded page.
  expect(sessionStorage.getItem('earmark-pkce-verifier')).toBe('verifier-7');
});

it('an open tapped before the service worker settles waits for it (final review)', async () => {
  // Task 8 moved the SW wait off the first paint; an early tap must not
  // hand out a /stream/ URL that no service worker will intercept.
  const drive = new FakeDrive();
  const first = await bootTestApp({ drive, credentials: CREDS, tokens: TOKENS });
  await first.ctx.setRootId(ids.root);
  await first.ctx.refreshLibrary();
  resetAppContext();
  let settle!: () => void;
  const gate = new Promise<void>((r) => (settle = r));
  const { ctx } = await bootTestApp({
    drive,
    credentials: CREDS,
    tokens: TOKENS,
    kv: first.ctx.local, // the same device: its cached library paints first
    awaitNetwork: false,
    awaitReady: async () => {
      await gate;
      streamingAvailable.set(false);
      return 'unavailable';
    },
  });
  const book = Object.values(get(library).books)[0]!;
  expect(book).toBeDefined(); // the first paint comes from the cached library
  const opening = ctx.openBook(book);
  settle();
  await expect(opening).rejects.toBeInstanceOf(StreamingUnavailableError);
});
