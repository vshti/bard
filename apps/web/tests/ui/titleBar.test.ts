// @vitest-environment jsdom
/** Plan 2.3: the title bar of the Windows app: its buttons, moving the window, and the search. */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import TitleBar from '../../src/ui/components/TitleBar.svelte';
import { bookKeys } from '../../src/ui/bookKeys';
import { indexEntries, library, progressByBook } from '../../src/ui/stores/app';

const opened = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../src/ui/stores/app', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/ui/stores/app')>()),
  openAndShow: opened,
}));

const book = (id: string, title: string, seriesIds: string[] = []) => ({ id, title, seriesIds, files: [], pdfs: [] });
let maximized: (is: boolean) => void;
const desktop = { actOnWindow: vi.fn(), onMaximized: vi.fn((l: typeof maximized) => ((maximized = l), () => {})) };
const show = (props: object = {}) => render(TitleBar, { desktop: desktop as never, canSearch: true, quiet: false, ...props });
const options = () => screen.queryAllByRole('option').map((o) => o.querySelector('.hit-name')!.textContent!.trim());
const field = () => screen.getByRole<HTMLInputElement>('combobox');

beforeEach(() => {
  vi.clearAllMocks();
  location.hash = '';
  library.set({
    books: { a: book('a', 'Emma'), b: book('b', 'The Long Emma', ['s']), c: book('c', 'Dracula') },
    series: { s: { id: 's', title: 'Emma and others', parentSeriesId: null, bookIds: ['b'], childSeriesIds: [] } },
    top: [{ type: 'series', id: 's' }, { type: 'book', id: 'a' }, { type: 'book', id: 'c' }],
  } as never);
  indexEntries.set({ c: { bookId: 'c', parts: [], chapters: [], meta: { author: 'Bram Stoker', narrator: 'Karen Savage' } } } as never);
  progressByBook.set({ c: { bookId: 'c', bookPositionMs: 5, updatedAt: '2026-12-01T00:00:00Z', finished: false } } as never);
});
afterEach(cleanup);

it('its buttons do what Windows does', async () => {
  show();
  for (const [name, act] of [['Minimize', 'minimize'], ['Maximize', 'maximize'], ['Close', 'close']] as const) {
    await fireEvent.click(screen.getByRole('button', { name }));
    expect(desktop.actOnWindow).toHaveBeenLastCalledWith(act);
  }
  maximized(true);
  expect(await screen.findByRole('button', { name: 'Restore' })).toBeTruthy();
});

it('the bar moves the window, twice fills the screen; its buttons and the field do neither', async () => {
  const { container } = show();
  const bar = container.querySelector('.title-bar')!;
  await fireEvent.mouseDown(bar, { button: 0, detail: 1 });
  expect(desktop.actOnWindow).toHaveBeenLastCalledWith('drag');
  await fireEvent.mouseDown(bar, { button: 0, detail: 2 });
  expect(desktop.actOnWindow).toHaveBeenLastCalledWith('maximize');
  desktop.actOnWindow.mockClear();
  await fireEvent.mouseDown(bar, { button: 2, detail: 1 });
  await fireEvent.mouseDown(field(), { button: 0, detail: 1 });
  await fireEvent.mouseDown(screen.getByRole('button', { name: 'Back' }), { button: 0, detail: 1 });
  expect(desktop.actOnWindow).not.toHaveBeenCalled();
});

it.each(['k', 'f'])('Ctrl+%s asks for the search; the arrows and Enter open a book', async (key) => {
  show();
  await fireEvent.keyDown(window, { key, ctrlKey: true });
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
  expect(options()).toEqual(['DraculaBram Stoker']);
  await fireEvent.input(field(), { target: { value: 'emma' } });
  expect(options()).toEqual(['Emma and others', 'Emma', 'The Long Emma']);
  await fireEvent.keyDown(field(), { key: 'ArrowDown' });
  await fireEvent.keyDown(field(), { key: 'Enter' });
  expect(opened).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }));
  await tick();
  expect(options()).toEqual([]);
  expect(field().value).toBe('');
});

it('finds a narrator, goes round at the ends, and opens a series', async () => {
  show();
  field().focus();
  await fireEvent.input(field(), { target: { value: 'savage' } });
  expect(options()).toEqual(['DraculaBram Stoker']);
  await fireEvent.input(field(), { target: { value: 'emma' } });
  await fireEvent.keyDown(field(), { key: 'ArrowUp' });
  expect(screen.getByRole('option', { selected: true }).textContent).toContain('The Long Emma');
  await fireEvent.keyDown(field(), { key: 'ArrowDown' });
  await fireEvent.keyDown(field(), { key: 'Enter' });
  expect(location.hash).toBe('#/series/s');
});

it('Escape gives the focus back, and goes no further', async () => {
  const button = document.body.appendChild(document.createElement('button'));
  const outside = vi.fn();
  window.addEventListener('keydown', outside);
  button.focus();
  show();
  await fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
  outside.mockClear();
  await fireEvent.keyDown(field(), { key: 'Escape' });
  expect(document.activeElement).toBe(button);
  expect(outside).not.toHaveBeenCalled();
  window.removeEventListener('keydown', outside);
  button.remove();
});

it('over the player it only comes when asked for; in setup, or under a question, not at all', async () => {
  const { rerender } = show({ quiet: true });
  expect(screen.queryByRole('combobox')).toBeNull();
  const question = document.body.appendChild(document.createElement('div'));
  question.setAttribute('aria-modal', 'true');
  await fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  expect(screen.queryByRole('combobox')).toBeNull();
  question.remove();
  await fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
  await rerender({ canSearch: false });
  expect(screen.queryByRole('combobox')).toBeNull();
});

it('Escape closes the search also when a click or Tab began it', async () => {
  show();
  field().focus();
  await tick();
  expect(field().getAttribute('aria-expanded')).toBe('true');
  await fireEvent.keyDown(field(), { key: 'Escape' });
  expect(field().getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).not.toBe(field());
});

it('hears Ctrl+K from a page of a book', async () => {
  show({ quiet: true });
  const e = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true });
  bookKeys.forEach((wants) => wants(e));
  expect(e.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(document.activeElement).toBe(field()));
  cleanup();
  expect(bookKeys.size).toBe(0);
});

/** Its styles are in every build, also where there is no title bar. */
it("hides the menu's lyre only under the bar itself", () => {
  expect(readFileSync('src/ui/components/TitleBar.svelte', 'utf8')).not.toMatch(/:global\(\.app-shell \.sidebar/);
});
