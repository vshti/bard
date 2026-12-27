// @vitest-environment jsdom
/**
 * Plan 1.2 Task 1: demo mode boots the real app graph against an in-memory
 * Drive, in known states, with no Google account.
 */
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { demoSourcesFor, startDemo, DEMO_IDS, type DemoOptions } from '../../src/dev/demo';
import { isEbook } from '../../src/core/types';
import { continueBook, unavailableIds } from '../../src/ui/libraryView';
import {
  authState,
  controllerState,
  downloadedIds,
  getAppContext,
  indexEntries,
  library,
  positionMove,
  progressByBook,
  resetAppContext,
} from '../../src/ui/stores/app';
import { freshIndexedDB } from '../integration/harness';

const AUDIO_DIR = join(process.cwd(), 'tests', 'fixtures', 'audio');

const opts = (scenario: DemoOptions['scenario']): DemoOptions => ({
  scenario,
  latencyMs: 0,
  loadAudio: async (name) => new Uint8Array(await readFile(join(AUDIO_DIR, name))),
  makeCover: async (hue) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, hue & 255]),
  awaitReady: async () => {},
});

beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto);
  const urlCtor = URL as unknown as { createObjectURL?: (b: Blob) => string };
  urlCtor.createObjectURL ??= () => 'blob:fake';
  freshIndexedDB();
  resetAppContext();
  library.set({ rootId: '', books: {}, series: {}, top: [] });
  progressByBook.set({});
  downloadedIds.set(new Set());
});

afterEach(() => {
  resetAppContext();
  vi.unstubAllGlobals();
});

it('library scenario: 8 audiobooks, 3 ebooks, a series of 3, a nested series, known progress states', async () => {
  await startDemo(opts('library'));
  const lib = get(library);
  const books = Object.values(lib.books);
  expect(books.filter((b) => !isEbook(b))).toHaveLength(8);
  expect(books.filter(isEbook)).toHaveLength(3);
  expect(lib.roots!.map((r) => [r.name, r.bookIds.length])).toEqual([['Audiobooks', 8], ['Ebooks', 3]]);
  const series = Object.values(lib.series);
  expect(series.some((s) => s.bookIds.length === 3)).toBe(true);
  expect(series.some((s) => s.parentSeriesId !== null)).toBe(true);

  const progress = get(progressByBook);
  expect(progress[DEMO_IDS.finished]?.finished).toBe(true);
  expect(progress[DEMO_IDS.partial]?.bookPositionMs).toBe(72_000);
  expect(get(downloadedIds).has(DEMO_IDS.downloaded)).toBe(true);
  const state = { library: lib, index: get(indexEntries), progress, downloaded: get(downloadedIds) };
  expect(unavailableIds(state)).toEqual([DEMO_IDS.unavailable]);
  expect(continueBook(state)?.id).toBe(DEMO_IDS.partial);
  expect(get(authState)).toBe('signed-in');
});

it('every audiobook has a cover file in its folder, and every ebook a cover inside', async () => {
  await startDemo(opts('library'));
  const ctx = getAppContext()!;
  for (const book of Object.values(get(library).books)) {
    const entry = await ctx.index.ensure(book);
    expect(isEbook(book) ? entry.embeddedCover : book.sidecars.cover, book.title).toBeTruthy();
    expect(await ctx.covers.getCover(entry), book.title).not.toBeNull();
  }
});

it('empty scenario: signed in with a root but no books', async () => {
  await startDemo(opts('empty'));
  expect(get(authState)).toBe('signed-in');
  expect(Object.keys(get(library).books)).toHaveLength(0);
  expect(getAppContext()!.getRootId()).toBeTruthy();
});

it('first-run scenario: no key yet', async () => {
  await startDemo(opts('first-run'));
  expect(get(authState)).toBe('no-credentials');
  expect(getAppContext()!.getRootId()).toBeNull();
});

it('conflict scenario: opening the 40 % book prompts', async () => {
  await startDemo(opts('conflict'));
  const ctx = getAppContext()!;
  const book = get(library).books[DEMO_IDS.partial];
  const result = await ctx.openBook(book);
  expect(result.kind).toBe('conflict');
});

it("follow scenario: opening the 40 % book continues at the iPad's newer position (plan 1.5)", async () => {
  await startDemo(opts('follow'));
  const ctx = getAppContext()!;
  const result = await ctx.openBook(get(library).books[DEMO_IDS.partial]!);
  expect(result.kind).toBe('ok');
  expect(get(controllerState)?.bookMs).toBe(140_000);
  expect(get(positionMove)).toMatchObject({ toMs: 140_000, deviceName: 'iPad', previous: { bookPositionMs: 72_000 } });
});

it('offline scenario: Drive calls fail after boot', async () => {
  await startDemo(opts('offline'));
  expect(Object.keys(get(library).books)).toHaveLength(11);
  await expect(getAppContext()!.drive.getFile('root')).rejects.toThrow();
});

it('demo sources point at the static demo audio, not /stream/', async () => {
  await startDemo(opts('library'));
  const book = get(library).books[DEMO_IDS.partial];
  expect(demoSourcesFor(book, '/').map((s) => s.url)).toEqual(['/demo/audio/chapters.m4b']);
});

it("demo never touches the real sign-in record (review: demo on 5173 wiped real credentials)", async () => {
  const { TokenStore } = await import('../../src/platform/web/tokenStore');
  const real = new TokenStore();
  await real.setCredentials({ clientId: 'owner-real.apps.googleusercontent.com', clientSecret: 'owner-secret' });
  await real.setTokens({ accessToken: 'owner-access', expiresAt: Date.now() + 3_600_000, refreshToken: 'owner-refresh' });
  await startDemo(opts('library'));
  expect(get(authState)).toBe('signed-in');
  const after = new TokenStore();
  expect(await after.getCredentials()).toEqual({ clientId: 'owner-real.apps.googleusercontent.com', clientSecret: 'owner-secret' });
  expect((await after.getTokens())?.refreshToken).toBe('owner-refresh');
});

it('chapters scenario: the library, and a book with 12 badly named chapters', async () => {
  await startDemo(opts('chapters'));
  const { books } = get(library);
  expect(Object.keys(books)).toHaveLength(12);
  const entry = await getAppContext()!.index.ensure(books[DEMO_IDS.chapters]!);
  expect(entry.chapters).toHaveLength(12);
  expect(entry.chapters.slice(0, 3)).toEqual([
    { title: 'Prologue', startMs: 0 },
    { title: 'Part 1 - rbw', startMs: 15_000 },
    { title: 'Part 2 - rbw', startMs: 30_000 },
  ]);
  expect(entry.parts[0]!.durationMs).toBeGreaterThan(175_000);
});

it('the three ebooks: a plain one, one with 8 h 10 min of narration, and a protected one', async () => {
  await startDemo(opts('library'));
  const read = async (id: string) => getAppContext()!.index.ensure(get(library).books[id]!);
  expect(await read(DEMO_IDS.ebook)).toMatchObject({ meta: { title: 'The Paper Compass', author: 'Ida Marlow' }, ebook: { narrated: false } });
  expect((await read(DEMO_IDS.narrated)).ebook).toEqual({ narrated: true, narrationMs: 29_400_000 });
  expect(await read(DEMO_IDS.locked)).toMatchObject({ meta: { title: 'The Glass Orchard' }, ebook: { locked: 'protected' } });
});
