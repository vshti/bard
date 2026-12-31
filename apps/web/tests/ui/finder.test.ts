// @vitest-environment jsdom
/** The search from anywhere: what it finds beside books and series, and where a choice leads. */
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tick } from 'svelte';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import SearchPanel from '../../src/ui/components/SearchPanel.svelte';
import { bookmarkHits, quickSearch } from '../../src/ui/libraryView';
import { searchOpen } from '../../src/ui/stores/layout';
import { libraryChoice, librarySearch } from '../../src/ui/stores/libraryChoice';
import { hiddenBooks, indexEntries, library, markToShow, progressByBook } from '../../src/ui/stores/app';
import { EVERYTHING } from '../../src/ui/libraryChoice';

const h = vi.hoisted(() => ({ opened: vi.fn(async () => {}), ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ui/stores/app')>()),
  openAndShow: h.opened,
  getAppContext: () => h.ctx,
}));

const book = (id: string, title: string, over = {}) => ({ id, title, kind: 'file', parts: [], seriesId: null, seriesIndex: null, sidecars: {}, ...over });
const mark = (id: string, over = {}) => ({ id, bookPositionMs: 70_000, createdAt: `2026-12-0${id.length}T00:00:00Z`, ...over });
const names = () => screen.queryAllByRole('option').map((o) => o.querySelector('.hit-name')!.textContent!.trim());
const field = () => screen.getByRole<HTMLInputElement>('combobox');

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  location.hash = '#/';
  hiddenBooks.set(new Set());
  markToShow.set(null);
  librarySearch.set('');
  library.set({
    rootId: 'r',
    books: { a: book('a', 'Kindling'), b: book('b', 'Flame'), e: book('e', 'Paper', { epub: { fileId: 'e', name: 'e.epub', size: 1 } }), h: book('h', 'Secret') },
    series: {},
    top: ['a', 'b', 'e', 'h'].map((id) => ({ type: 'book', id })),
  } as never);
  const entry = (bookId: string, author: string) => ({ bookId, parts: [{ fileId: bookId, durationMs: 200_000 }], chapters: [{ title: 'Dawn', startMs: 0 }, { title: 'The Toll Bridge', startMs: 60_000 }], meta: { author } });
  indexEntries.set({ a: entry('a', 'Mara Ellison'), b: entry('b', 'mara ellison'), h: entry('h', 'Mara Hidden') } as never);
  progressByBook.set({});
  const marks = [
    { bookId: 'a', mark: mark('1', { note: 'where the lamp goes out' }) },
    { bookId: 'b', mark: mark('22') },
    { bookId: 'e', mark: mark('333', { name: 'A lamp-lit page', partFileId: 'e!c1.xhtml' }) },
    { bookId: 'h', mark: mark('4444', { note: 'hidden lamp' }) },
  ];
  h.ctx = { services: { everyBookmark: vi.fn(async () => marks) } };
});

async function search(words: string): Promise<void> {
  render(SearchPanel, { canSearch: true });
  await fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
  await fireEvent.input(field(), { target: { value: words } });
}

describe('what it finds', () => {
  it('an author once, however it is written, with the number of books; none that is hidden', async () => {
    hiddenBooks.set(new Set(['h']));
    await search('mara');
    expect(names()).toEqual(['Mara Ellison', 'KindlingMara Ellison', 'Flamemara ellison']);
    expect(screen.getByText('2 books')).toBeTruthy();
  });

  it('bookmarks by note, by name and by chapter, but not those of a hidden book', async () => {
    hiddenBooks.set(new Set(['h']));
    await search('lamp');
    await vi.waitFor(() => expect(names()).toEqual(['A lamp-lit pagePaper', 'where the lamp goes outKindling']));
    await fireEvent.input(field(), { target: { value: 'toll' } });
    expect(names()).toEqual(['The Toll BridgeFlame', 'where the lamp goes outKindling']);
    expect(screen.getByText('The Toll Bridge, 1:10')).toBeTruthy();
  });

  it('says how many books there are when it shows only some', () => {
    const books = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`x${i}`, book(`x${i}`, `Tale ${i}`)]));
    const state = { library: { rootId: '', books, series: {}, top: [] }, index: {}, progress: {}, downloaded: new Set<string>() } as never;
    expect(quickSearch(state, 'tale')).toMatchObject({ more: 11 });
    expect(quickSearch(state, 'tale').books).toHaveLength(8);
    expect(quickSearch(state, 'tale 1').more).toBeUndefined();
  });

  it('no bookmark without words', () => {
    expect(bookmarkHits({ library: get(library), index: {} }, [{ bookId: 'a', mark: mark('1') }], ' ')).toEqual([]);
  });
});

describe('where a choice leads', () => {
  it('an author: to their books in the Library, with nothing else chosen there', async () => {
    libraryChoice.set({ ...EVERYTHING, status: 'finished' });
    await search('ellison');
    await fireEvent.keyDown(field(), { key: 'Enter' });
    await vi.waitFor(() => expect(location.hash).toBe('#/library'));
    expect(get(librarySearch)).toBe('Mara Ellison');
    expect(get(libraryChoice)).toEqual(EVERYTHING);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a bookmark of an audiobook: to its place in the player; of a page: to the reader', async () => {
    hiddenBooks.set(new Set(['h']));
    await search('lamp');
    await vi.waitFor(() => expect(names()).toHaveLength(2));
    await fireEvent.click(screen.getByText('where the lamp goes out'));
    await vi.waitFor(() => expect(h.opened).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), { as: 'listen', at: expect.objectContaining({ id: '1' }) }));
    expect(get(markToShow)).toBeNull();
    cleanup();
    await search('lamp');
    await vi.waitFor(() => expect(names()).toHaveLength(2));
    await fireEvent.click(screen.getByText('A lamp-lit page'));
    await vi.waitFor(() => expect(h.opened).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'e' }), { as: 'read' }));
    expect(get(markToShow)).toMatchObject({ bookId: 'e', mark: { id: '333' } });
  });
});

describe('the panel', () => {
  it('Escape closes it and gives the focus back; ⌘K opens it too', async () => {
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();
    render(SearchPanel, { canSearch: true });
    await fireEvent.keyDown(window, { key: 'k', metaKey: true });
    await vi.waitFor(() => expect(document.activeElement).toBe(field()));
    await fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
    button.remove();
  });

  it('not over a question, and not in Setup', async () => {
    const question = document.body.appendChild(document.createElement('div'));
    question.setAttribute('aria-modal', 'true');
    const { rerender } = render(SearchPanel, { canSearch: true });
    await fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    expect(get(searchOpen)).toBe(false);
    question.remove();
    await rerender({ canSearch: false });
    await fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    await tick();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
