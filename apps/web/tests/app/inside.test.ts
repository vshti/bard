// @vitest-environment jsdom
/** The search inside all books: what is on this device at once, the rest when it is asked for. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createInside, WORDS_PREFIX, type Inside, type InsideDeps } from '../../src/app/inside';
import { UnreadableError } from '../../src/app/reading';
import type { Book, Library } from '../../src/core/types';
import { Kv } from '../fakes/kv';

const page = (text: string): string => `<html xmlns="http://www.w3.org/1999/xhtml"><body><p>${text}</p></body></html>`;
const ebook = (id: string): Book => ({ id, title: id, parts: [], sidecars: {}, epub: { fileId: `${id}-file`, name: `${id}.epub`, size: 9, modifiedTime: '', md5: id } }) as unknown as Book;
const audio = (id: string): Book => ({ id, title: id, sidecars: {}, parts: [{ fileId: `${id}1` }, { fileId: `${id}2` }] }) as unknown as Book;

let inside: Inside;
let kv: Kv;
let texts: Record<string, string>;
let fetched: string[];
let broken: Record<string, Error>;
let used: Record<string, string>;
let here: Set<string>;
const shown = writable<Library>({ books: {} } as unknown as Library);
const written = writable<ReadonlySet<string>>(new Set());

const spokenText = (bookId: string) => ({
  chapters: [{ title: 'The quay', units: 10 }],
  search: (query: string) => (texts[bookId]!.includes(query) ? [{ before: 'a ', match: query, after: ' b', bookMs: 61_000, sentence: { file: 1, beginMs: 1000, place: { chapter: 0, unit: 0 } } }] : []),
});

beforeEach(() => {
  vi.useFakeTimers();
  kv = new Kv();
  fetched = [];
  broken = {};
  used = {};
  here = new Set();
  texts = { emma: 'The fog came in.', bleak: 'Fog everywhere, and fog again.', tale: 'the fog' };
  shown.set({ books: Object.fromEntries([ebook('emma'), ebook('bleak'), audio('tale'), audio('mute')].map((b) => [b.id, b])) } as unknown as Library);
  written.set(new Set(['tale']));
  inside = createInside({
    local: kv,
    shown,
    entries: writable({}),
    lastUsed: (id) => used[id] ?? '',
    reading: {
      textOf: async (id: string) => {
        fetched.push(id);
        if (broken[id]) throw broken[id];
        const list = [{ path: 'a', units: texts[id]!.length }];
        return { files: { text: async () => page(texts[id]!) }, chapters: writable({ list, counted: true }), toc: writable([{ title: 'One', depth: 0, place: { chapter: 0, unit: 0 } }]) };
      },
    } as unknown as InsideDeps['reading'],
    spoken: { books: written, here: async () => here, textOf: async (id: string) => ({ text: spokenText(id) }) } as unknown as InsideDeps['spoken'],
  });
});
afterEach(() => {
  inside.stop();
  vi.useRealTimers();
});

const search = async (query: string): Promise<void> => {
  inside.type(query);
  await vi.advanceTimersByTimeAsync(600);
};
const state = () => get(inside);
const found = (): Array<[string, number]> => state().found.map(({ bookId, hits }) => [bookId, hits.length]);

it('fetches nothing unasked, says which texts are not here, and finds in them once they are', async () => {
  used = { bleak: '2026-12-01', emma: '2026-12-30' };
  await search('fog');
  expect([found(), state().is, state().notHere, fetched]).toEqual([[], 'done', ['emma', 'bleak', 'tale'], []]);
  const done = inside.getRest();
  await vi.advanceTimersByTimeAsync(3000);
  await done;
  expect(found()).toEqual([['emma', 1], ['bleak', 2], ['tale', 1]]);
  expect([state().notHere, state().getting, state().failed]).toEqual([[], null, false]);
  expect(state().found[0]!.hits[0]).toMatchObject({ before: 'The ', match: 'fog', after: ' came in.', chapter: 'One', units: 3, place: { partFileId: 'emma-file!a' } });
  expect(state().found[2]!.hits[0]).toMatchObject({ chapter: 'The quay', place: { partFileId: 'tale2', partOffsetMs: 1000, bookPositionMs: 61_000 } });
  // The next time, and after a start, they are here.
  inside.leave();
  fetched = [];
  here.add('tale');
  await search('came in');
  expect([found(), fetched, state().searched]).toEqual([[['emma', 1]], [], 3]);
});

it('a text of an older version of the book is not searched', async () => {
  await kv.set(`${WORDS_PREFIX}emma`, { v: 1, key: 'older', chapters: [{ path: 'a', units: 3, text: 'fog', jumps: [] }], toc: [] });
  await search('fog');
  expect([found(), state().notHere]).toEqual([[], ['bleak', 'emma', 'tale']]);
});

it('without a connection it says so and can go on; a book that cannot be read is left out', async () => {
  broken = { bleak: new UnreadableError('offline'), emma: new UnreadableError('protected') };
  await search('fog');
  void inside.getRest();
  await vi.advanceTimersByTimeAsync(3000);
  expect([found(), state().notHere, state().failed]).toEqual([[['tale', 1]], ['bleak'], true]);
  broken = {};
  void inside.getRest();
  await vi.advanceTimersByTimeAsync(3000);
  expect([found().map(([id]) => id), state().failed]).toEqual([['bleak', 'tale'], false]);
});

it('other words while texts are being fetched: each book is found once, by the new words', async () => {
  await search('fog');
  void inside.getRest();
  await search('everywhere');
  await vi.advanceTimersByTimeAsync(3000);
  expect(found()).toEqual([['bleak', 1]]);
  expect(state().searched).toBe(3);
});

it('one letter finds nothing, and a stop leaves the rest for later', async () => {
  await search('f');
  expect(state().is).toBe('short');
  await search('fog');
  void inside.getRest();
  inside.stopGetting();
  await vi.advanceTimersByTimeAsync(3000);
  expect(state().getting).toBeNull();
  expect(state().notHere.length).toBeGreaterThan(0);
});
