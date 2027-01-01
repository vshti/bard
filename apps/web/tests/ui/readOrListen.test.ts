// @vitest-environment jsdom
/** Plan 4.3 Task 7: a narrated ebook opens for reading or for listening: what a tap does, the question, the buttons, the switch. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import '@testing-library/jest-dom/vitest';
import {
  askedHow, indexEntries, library, listenNotice, openAndShow, progressByBook, resetAppContext, setAppContext,
  type AppContext, type Book, type IndexEntry, type ProgressRecord,
} from '../../src/ui/stores/app';
import AskHow from '../../src/ui/components/AskHow.svelte';
import BookMenu from '../../src/ui/components/BookMenu.svelte';
import Hero from '../../src/ui/components/Hero.svelte';
import ListenNotice from '../../src/ui/components/ListenNotice.svelte';
import { notePlayerEntry, swapLayer } from '../../src/ui/playerLayer';

const book = (id: string): Book => ({ id, kind: 'file', title: 'Tidewater', parts: [], epub: { fileId: id, name: 'T.epub', size: 1 }, seriesId: null, seriesIndex: null, sidecars: {} });
const entry = (id: string, narrated: boolean): IndexEntry => ({ bookId: id, partsKey: id, meta: { title: 'Tidewater' }, parts: [], chapters: [], ebook: { narrated } });
const T = book('t');
const PLAIN = book('p');

const kept = new Map<string, unknown>();
const playOpened = vi.fn(async () => {});
const dropOpening = vi.fn();
const openBook = vi.fn<(b: Book, o?: object) => Promise<{ kind: string }>>(async () => ({ kind: 'none' }));

beforeEach(() => {
  kept.clear();
  vi.clearAllMocks();
  openBook.mockImplementation(async () => ({ kind: 'none' }));
  history.replaceState(null, '', '#/library');
  library.set({ books: { t: T, p: PLAIN }, series: {}, top: [] } as never);
  indexEntries.set({ t: entry('t', true), p: entry('p', false) });
  progressByBook.set({});
  askedHow.set(null);
  listenNotice.set(null);
  setAppContext({
    openBook, dropOpening, controller: { playOpened },
    local: { get: async (k: string) => kept.get(k), set: async (k: string, v: unknown) => void kept.set(k, v), del: async (k: string) => void kept.delete(k) },
  } as unknown as AppContext);
});
afterEach(() => {
  cleanup();
  resetAppContext();
  vi.useRealTimers();
});

describe('a tap', () => {
  it('asks the first time, and opens nothing', async () => {
    await openAndShow(T);
    expect(get(askedHow)).toBe('t');
    expect(location.hash).toBe('#/library');
    expect(openBook).not.toHaveBeenCalled();
  });

  it('opens it as it was used last', async () => {
    await openAndShow(T, { as: 'listen' });
    expect(location.hash).toBe('#/player');
    expect(playOpened).toHaveBeenCalledWith('t');
    history.replaceState(null, '', '#/library');
    await openAndShow(T);
    expect(openBook).toHaveBeenCalledTimes(2);
    kept.set('used-as/t', 'read');
    await openAndShow(T);
    expect(location.hash).toBe('#/read/t');
    expect(get(askedHow)).toBeNull();
  });

  it.each([['t!a.mp3', '#/player'], ['t!c.xhtml', '#/read/t']])('never used here, it goes by the place: %s', async (partFileId, hash) => {
    progressByBook.set({ t: { bookId: 't', partFileId, partOffsetMs: 1, bookPositionMs: 1 } as ProgressRecord });
    await openAndShow(T);
    expect(location.hash).toBe(hash);
  });

  it('opens a book without narration for reading, without a question', async () => {
    await openAndShow(PLAIN);
    expect(location.hash).toBe('#/read/p');
  });

  it('counts only the last time, also while the first one is still looked up', async () => {
    const first = openAndShow(T);
    await openAndShow(PLAIN);
    await first;
    expect(location.hash).toBe('#/read/p');
    expect(get(askedHow)).toBeNull();
  });
});

describe('the question', () => {
  it.each(['Read', 'Listen'])('%s opens it so', async (name) => {
    render(AskHow);
    askedHow.set('t');
    await fireEvent.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(location.hash).toBe(name === 'Read' ? '#/read/t' : '#/player'));
    expect(get(askedHow)).toBeNull();
  });

  it('goes when the book does', async () => {
    render(AskHow);
    askedHow.set('t');
    await screen.findByRole('button', { name: 'Read' });
    library.set({ books: {}, series: {}, top: [] } as never);
    await waitFor(() => expect(get(askedHow)).toBeNull());
  });
});

describe('getting ready to listen', () => {
  it('says so only when it takes a while', async () => {
    vi.useFakeTimers();
    let done!: (r: { kind: string }) => void;
    openBook.mockImplementation(() => new Promise((r) => (done = r)));
    render(ListenNotice);
    const opened = openAndShow(T, { as: 'listen' });
    await vi.advanceTimersByTimeAsync(400);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(screen.getByRole('status')).toHaveTextContent('Getting Tidewater ready');
    done({ kind: 'none' });
    await opened;
    expect(get(listenNotice)).toBeNull();
    expect(location.hash).toBe('#/player');
  });

  it.each([['offline', 'needs a connection'], ['silent', 'no narration'], ['damaged', 'couldn\'t open the narration']])('stays, and says why not: %s', async (why, words) => {
    openBook.mockRejectedValue(Object.assign(new Error('no'), { why }));
    render(ListenNotice);
    await openAndShow(T, { as: 'listen' });
    expect(location.hash).toBe('#/library');
    expect(screen.getByRole('status')).toHaveTextContent(words);
    await fireEvent.click(screen.getByRole('button', { name: 'Read instead' }));
    await waitFor(() => expect(location.hash).toBe('#/read/t'));
    expect(get(listenNotice)).toBeNull();
    expect(kept.has('used-as/t')).toBe(false);
  });
});

describe('buttons', () => {
  it('Home has both for a narrated book, and only Read for another', async () => {
    const { unmount } = render(Hero, { book: T, entry: get(indexEntries).t, record: undefined } as never);
    expect(within(screen.getByRole('region')).getAllByRole('button').map((b) => b.textContent?.trim()).filter(Boolean)).toEqual(['Read', 'Listen', 'Details']);
    await fireEvent.click(screen.getByRole('button', { name: 'Listen' }));
    await waitFor(() => expect(location.hash).toBe('#/player'));
    unmount();
    render(Hero, { book: PLAIN, entry: get(indexEntries).p, record: undefined } as never);
    expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
  });

  it('its menu has both, but not in the player', () => {
    const props = { book: T, downloaded: false, finished: false };
    const { unmount } = render(BookMenu, props as never);
    expect(screen.getByRole('button', { name: 'Read' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Listen' })).toBeVisible();
    unmount();
    render(BookMenu, { ...props, playerControls: true } as never);
    expect(screen.queryByRole('button', { name: 'Listen' })).toBeNull();
    expect(screen.getByText('Player controls')).toBeVisible();
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Player', 'Book']);
  });
});

it('the switch stays in one entry of the history, which keeps where it came from', async () => {
  location.hash = '#/player';
  notePlayerEntry('#/library');
  const { length } = history;
  for (const hash of ['#/read/t', '#/player', '#/read/t']) {
    swapLayer(hash);
    notePlayerEntry('#/elsewhere');
    expect(location.hash).toBe(hash);
  }
  expect(history.length).toBe(length);
  expect(history.state).toEqual({ from: '#/library' });
});
