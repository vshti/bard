// @vitest-environment jsdom
/**
 * Plan 1.6 Task 4: the Edit book sheet. The services are stubs here: what they
 * do with a change is tested in integration/editBooks.test.ts, and the real
 * layout and images in e2e/editBook.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { get } from 'svelte/store';
import type { BookForEdit } from '../../src/app/services';
import { coverUrls, editingBookId, library, type Book, type Series } from '../../src/ui/stores/app';
import LibraryScreen from '../../src/ui/screens/Library.svelte';
import BookMenu from '../../src/ui/components/BookMenu.svelte';
import EditHost from '../../src/ui/components/edit/EditHost.svelte';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const BOOK: Book = {
  id: 'rbw',
  kind: 'file',
  title: 'Ribbonwood',
  parts: [{ fileId: 'f-rbw', name: 'ribbonwood_64k.m4b', ext: 'm4b', size: 1000 }],
  seriesId: 'wood',
  seriesIndex: 2,
  sidecars: {},
};
const series = (id: string, title: string, parentSeriesId: string | null = null): Series => ({
  id,
  title,
  parentSeriesId,
  bookIds: [],
  childSeriesIds: [],
});

/** Title and series were edited before; author and number were not. */
function loaded(over: Partial<BookForEdit> = {}): BookForEdit {
  return {
    ebook: false,
    title: { original: 'ribbonwood_64k', current: 'Ribbonwood' },
    author: { original: 'Ann Author', current: 'Ann Author' },
    series: { original: null, current: { id: 'wood', title: 'Woodland' } },
    seriesIndex: { original: 2, current: 2 },
    details: { description: { file: null, own: null }, narrator: { file: null, own: null }, genres: { file: null, own: null }, moods: { file: null, own: null }, year: { file: null, own: null } },
    coverEdited: false,
    seriesOptions: [
      { id: 'fan', label: 'Fantasy', title: 'Fantasy', topLevel: true },
      { id: 'wood', label: 'Fantasy › Woodland', title: 'Woodland', topLevel: false },
      { id: 'mys', label: 'Mysteries', title: 'Mysteries', topLevel: true },
    ],
    chapters: Array.from({ length: 12 }, (_, i) => ({ key: `f@${i}`, startMs: i, original: `Part ${i}`, current: `Part ${i}` })),
    onlyChapter: null,
    ...over,
  };
}

const jpeg = (byte: number) => ({ mime: 'image/jpeg' as const, data: new Uint8Array([byte]) });
let bookForEdit: ReturnType<typeof vi.fn>;
let saveBookEdit: ReturnType<typeof vi.fn>;
let originalCover: ReturnType<typeof vi.fn>;
let prepareCover: ReturnType<typeof vi.fn>;
let confirm: ReturnType<typeof vi.fn>;
let urls: Set<string>;

beforeEach(() => {
  bookForEdit = vi.fn(async () => loaded());
  saveBookEdit = vi.fn(async () => {});
  originalCover = vi.fn(async () => new Blob(['original']));
  prepareCover = vi.fn(async () => jpeg(1));
  confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  urls = new Set();
  let n = 0;
  Object.assign(URL, {
    createObjectURL: () => {
      const url = `blob:preview-${++n}`;
      urls.add(url);
      return url;
    },
    revokeObjectURL: (url: string) => urls.delete(url),
  });
  h.ctx = {
    services: { bookForEdit, saveBookEdit, originalCover, canMerge: () => false },
    prepareCover,
    local: { get: async () => undefined },
  };
  library.set({
    rootId: 'root',
    books: { rbw: BOOK },
    series: { fan: series('fan', 'Fantasy'), wood: { ...series('wood', 'Woodland', 'fan'), bookIds: ['rbw'] }, mys: series('mys', 'Mysteries') },
    top: [{ type: 'series', id: 'fan' }, { type: 'book', id: 'rbw' }],
  });
  coverUrls.set({ rbw: 'blob:shown' });
  editingBookId.set(null);
});

afterEach(() => {
  cleanup();
  editingBookId.set(null);
  vi.unstubAllGlobals();
});

const sheet = () => screen.queryByRole('dialog', { name: 'Edit book' });
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const seriesShown = () => screen.getByLabelText<HTMLSelectElement>('Series').selectedOptions[0]!;
const reset = (what: string) => screen.getByRole('button', { name: `Reset ${what}` });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) => fireEvent.input(field(label), { target: { value } });
const pickSeries = (value: string) => {
  const option = [...field('Series').querySelectorAll('option')].find((o) => o.textContent === value)!;
  return fireEvent.change(field('Series'), { target: { value: option.value } });
};
const choose = (name = 'x.png') =>
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], name)] } });
const cover = () => screen.getByRole('img', { name: 'Current cover' });
/** What Save sent. */
const sent = () => saveBookEdit.mock.calls.map((c) => c.slice(1));

async function open(): Promise<void> {
  render(EditHost);
  editingBookId.set('rbw');
  await screen.findByLabelText('Title');
}

describe('opening', () => {
  it("Edit book is in a book's menu; it closes the menu and opens the sheet", async () => {
    render(LibraryScreen, { props: { mode: 'library' } });
    render(EditHost);
    const tile = screen.getByRole('button', { name: /^Ribbonwood,/ });
    tile.focus();
    await fireEvent.contextMenu(tile);
    await press('Edit book');
    expect(await screen.findByLabelText('Title')).toHaveValue('Ribbonwood');
    expect(bookForEdit).toHaveBeenCalledWith('rbw');
    expect(screen.queryByRole('navigation', { name: 'Actions for Ribbonwood' })).toBeNull();
    // And back to the tile, though the menu that opened it is gone.
    await press('Cancel');
    await waitFor(() => expect(tile).toHaveFocus());
  });

  it("it is not in a series' menu", () => {
    render(BookMenu, { props: { series: series('fan', 'Fantasy') } });
    expect(screen.queryByRole('button', { name: 'Edit book' })).toBeNull();
  });

  it('shows what the book has now', async () => {
    await open();
    expect(field('Author')).toHaveValue('Ann Author');
    expect(field('Number in series')).toHaveValue('2');
    const options = [...field('Series').querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toEqual(['None', 'Fantasy', 'Fantasy › Woodland', 'Mysteries', 'New series…']);
    expect(seriesShown()).toHaveTextContent('Fantasy › Woodland');
    expect(screen.queryByLabelText('Series name')).toBeNull();
    expect(cover()).toHaveAttribute('src', 'blob:shown');
    expect(screen.getByRole('button', { name: /Chapter names/ })).toHaveTextContent('12 chapters');
  });

  it('says it is loading, and can be closed meanwhile', async () => {
    bookForEdit.mockReturnValue(new Promise(() => {}));
    render(EditHost);
    editingBookId.set('rbw');
    expect(await screen.findByText('Loading…')).toBeInTheDocument();
    await press('Close');
    expect(sheet()).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('says so when the book cannot be loaded', async () => {
    bookForEdit.mockRejectedValue(new Error('rbw is not in the library'));
    render(EditHost);
    editingBookId.set('rbw');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't load this book. It may no longer be in your library.");
    expect(screen.queryByText('Loading…')).toBeNull();
  });

  it('once loaded, focus goes from the cross to the first button: no phone keyboard opens', async () => {
    let done!: (b: BookForEdit) => void;
    bookForEdit.mockReturnValue(new Promise<BookForEdit>((r) => (done = r)));
    render(EditHost);
    editingBookId.set('rbw');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
    done(loaded());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change cover' })).toHaveFocus());
  });

  it('but not when it went elsewhere meanwhile', async () => {
    let done!: (b: BookForEdit) => void;
    bookForEdit.mockReturnValue(new Promise<BookForEdit>((r) => (done = r)));
    render(EditHost);
    editingBookId.set('rbw');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());
    (document.activeElement as HTMLElement).blur();
    done(loaded());
    await screen.findByLabelText('Title');
    await new Promise((r) => setTimeout(r));
    expect(document.body).toHaveFocus();
  });

  it('focus goes to the page when what opened it is gone', async () => {
    const main = document.createElement('div');
    main.className = 'content';
    document.body.append(main);
    await open();
    await press('Cancel');
    await waitFor(() => expect(main).toHaveFocus());
    main.remove();
  });
});

describe('Reset', () => {
  it.each([
    ['title', 'Title', 'ribbonwood_64k', 'Other'],
    ['author', 'Author', 'Ann Author', ''],
    ['number', 'Number in series', '2', '7'],
  ])('%s: off while it equals the original, else it brings that back', async (what, label, original, other) => {
    await open();
    await type(label, original);
    expect(reset(what)).toBeDisabled();
    await type(label, other);
    expect(reset(what)).toBeEnabled();
    await press(`Reset ${what}`);
    expect(field(label)).toHaveValue(original);
    expect(reset(what)).toBeDisabled();
  });

  it('series', async () => {
    await open();
    await press('Reset series');
    expect(seriesShown()).toHaveTextContent('None');
    expect(reset('series')).toBeDisabled();
    await pickSeries('New series…');
    expect(reset('series')).toBeEnabled();
  });
});

describe('Save', () => {
  it('sends nothing when nothing changed', async () => {
    await open();
    await type('Title', 'Other');
    await type('Title', '  Ribbonwood ');
    await press('Save');
    await waitFor(() => expect(sheet()).toBeNull());
    expect(saveBookEdit).not.toHaveBeenCalled();
  });

  it('sends only what changed, trimmed', async () => {
    await open();
    await type('Author', ' B. Writer ');
    await press('Save');
    await waitFor(() => expect(sheet()).toBeNull());
    expect(saveBookEdit).toHaveBeenCalledTimes(1);
    expect(saveBookEdit.mock.calls[0]).toEqual(['rbw', { author: { value: 'B. Writer' } }]);
  });

  it('what changed or went elsewhere meanwhile is left alone', async () => {
    await open();
    await type('Author', 'B. Writer');
    library.update((l) => ({ ...l, books: { rbw: { ...BOOK, title: 'Elsewhere', seriesId: null } } }));
    library.update((l) => ({ ...l, books: {}, series: {}, top: [] }));
    expect(field('Author')).toHaveValue('B. Writer');
    await press('Save');
    expect(sent()).toEqual([[{ author: { value: 'B. Writer' } }]]);
  });

  it('sends a reset as null, also when the original was typed', async () => {
    await open();
    await press('Reset series');
    await type('Title', 'ribbonwood_64k');
    await press('Save');
    expect(sent()).toEqual([[{ title: null, series: null }]]);
  });

  it('None, no author and no number are values of their own', async () => {
    bookForEdit.mockResolvedValue(loaded({ series: { original: { id: 'mys', title: 'Mysteries' }, current: { id: 'wood', title: 'Woodland' } } }));
    await open();
    await pickSeries('None');
    await type('Author', '');
    await type('Number in series', '');
    await press('Save');
    expect(sent()).toEqual([[{ author: { value: '' }, series: { value: null }, seriesIndex: { value: null } }]]);
  });

  it.each([
    ['2,5', { seriesIndex: { value: 2.5 } }],
    [' 2.5 ', { seriesIndex: { value: 2.5 } }],
    ['0', { seriesIndex: { value: 0 } }],
    ['03', { seriesIndex: { value: 3 } }],
  ])('number %s', async (text, change) => {
    await open();
    await type('Number in series', text);
    await press('Save');
    expect(sent()).toEqual([[change]]);
  });

  it('a number that says the same is no change', async () => {
    await open();
    await type('Number in series', '2,0');
    expect(reset('number')).toBeDisabled();
    await press('Cancel');
    expect(confirm).not.toHaveBeenCalled();
    expect(sheet()).toBeNull();
  });

  it.each(['-1', 'abc', '1e3', '2.5.1', '9'.repeat(400)])('number %s: says so by the field, and does not save', async (text) => {
    await open();
    await type('Number in series', text);
    expect(screen.queryByText('Enter a number, or leave it blank.')).toBeNull(); // not while typing
    await press('Save');
    expect(field('Number in series')).toHaveAccessibleDescription('Enter a number, or leave it blank.');
    expect(field('Number in series')).toBeInvalid();
    await waitFor(() => expect(field('Number in series')).toHaveFocus());
    expect(saveBookEdit).not.toHaveBeenCalled();
    await type('Number in series', '1');
    expect(screen.queryByText('Enter a number, or leave it blank.')).toBeNull();
  });

  it('blank title and blank new series: a message by each', async () => {
    await open();
    await type('Title', '   ');
    await pickSeries('New series…');
    await type('Series name', ' ');
    await press('Save');
    expect(field('Title')).toHaveAccessibleDescription('Enter a title.');
    expect(field('Series name')).toHaveAccessibleDescription('Enter a series name.');
    await waitFor(() => expect(field('Title')).toHaveFocus());
    expect(saveBookEdit).not.toHaveBeenCalled();
    expect(sheet()).not.toBeNull();
  });

  it('a new series gets an id of its own', async () => {
    await open();
    await pickSeries('New series…');
    await type('Series name', ' Deep Sea ');
    await press('Save');
    expect(sent()).toEqual([[{ series: { value: { id: expect.stringMatching(/^bard-series-.{8,}$/), title: 'Deep Sea' } } }]]);
  });

  it('a name an existing top-level series has picks that one, whatever its capitals', async () => {
    await open();
    await pickSeries('New series…');
    await type('Series name', 'mYSTERIES');
    await press('Save');
    expect(sent()).toEqual([[{ series: { value: { id: 'mys', title: 'Mysteries' } } }]]);
  });

  it('also one that came after the sheet opened; but not a nested one', async () => {
    await open();
    library.update((l) => ({ ...l, series: { ...l.series, late: series('late', 'Late') } }));
    await pickSeries('New series…');
    await type('Series name', 'woodland');
    saveBookEdit.mockRejectedValueOnce(new Error('full'));
    await press('Save');
    await screen.findByText("Couldn't save. Try again.");
    await type('Series name', 'late');
    await press('Save');
    expect(sent()).toEqual([
      [{ series: { value: { id: expect.stringMatching(/^bard-series-/), title: 'woodland' } } }],
      [{ series: { value: { id: 'late', title: 'Late' } } }],
    ]);
  });

  it('a failed save keeps the sheet open with the text', async () => {
    saveBookEdit.mockRejectedValueOnce(new Error('storage is full'));
    await open();
    await type('Title', 'Better');
    await press('Save');
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't save. Try again.");
    expect(field('Title')).toHaveValue('Better');
    await press('Save');
    await waitFor(() => expect(sheet()).toBeNull());
    expect(saveBookEdit).toHaveBeenCalledTimes(2);
  });

  it('a second press while it saves does nothing, nor does closing', async () => {
    let done!: () => void;
    saveBookEdit.mockReturnValue(new Promise<void>((r) => (done = r)));
    await open();
    await type('Title', 'Better');
    await press('Save');
    await press('Save');
    await press('Cancel');
    expect(saveBookEdit).toHaveBeenCalledTimes(1);
    expect(sheet()).not.toBeNull();
    done();
    await waitFor(() => expect(sheet()).toBeNull());
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('while saving', () => {
  it('nothing can be typed that Save would miss', async () => {
    let fail!: (e: Error) => void;
    saveBookEdit.mockReturnValue(new Promise<void>((_, r) => (fail = r)));
    await open();
    await type('Title', 'Better');
    const save = screen.getByRole('button', { name: 'Save' });
    save.focus();
    await press('Save');
    for (const label of ['Title', 'Author', 'Series', 'Number in series']) expect(field(label), label).toBeDisabled();
    for (const what of ['title', 'cover']) expect(reset(what)).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Change cover' })).toBeDisabled();
    save.blur(); // as browsers do with a button that is switched off
    fail(new Error('storage is full'));
    await screen.findByText("Couldn't save. Try again.");
    expect(field('Title')).toBeEnabled();
    expect(field('Title')).toHaveValue('Better');
    await waitFor(() => expect(save).toHaveFocus());
  });
});

/** As a finger does: dragged by its header until the sheet goes out. */
function dragOut(): void {
  const send = (name: string, y: number): void => {
    const e = new PointerEvent(name, { bubbles: true, clientY: y, pointerId: 1, pointerType: 'touch', buttons: 1 });
    document.querySelector('.sheet-head')!.dispatchEvent(e);
  };
  send('pointerdown', 0);
  send('pointermove', 100);
  send('pointerup', 100);
}
const goBack = () => fireEvent(window, new Event('hashchange'));
/** Longer than the sheet moves, out and back in. */
const gone = () => new Promise((done) => setTimeout(done, 1200));

describe('closing', () => {
  const ways: Array<[string, () => unknown]> = [
    ['Cancel', () => press('Cancel')],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['the cross', () => press('Close')],
    ['the backdrop', () => fireEvent.click(document.querySelector('.sheet-backdrop')!)],
    ['leaving the page', () => fireEvent(window, new Event('hashchange'))],
  ];

  it.each(ways)('%s: at once when nothing changed', async (_, close) => {
    await open();
    await close();
    expect(sheet()).toBeNull();
    expect(get(editingBookId)).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(ways)('%s: asks when something changed', async (_, close) => {
    await open();
    await type('Title', 'Better');
    await close();
    expect(confirm).toHaveBeenCalledWith('Discard your changes?');
    expect(field('Title')).toHaveValue('Better');
    confirm.mockReturnValue(true);
    await close();
    expect(sheet()).toBeNull();
    expect(saveBookEdit).not.toHaveBeenCalled();
  });

  it('Back while a dragged sheet goes out asks once', async () => {
    await open();
    await type('Title', 'Better');
    for (const times of [1, 2]) {
      dragOut();
      await goBack();
      await gone();
      expect(confirm).toHaveBeenCalledTimes(times);
      expect(field('Title')).toHaveValue('Better');
      expect(document.querySelector('.sheet')!.getAttribute('style') ?? '').toBe('');
    }
    confirm.mockReturnValue(true);
    await goBack();
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(sheet()).toBeNull();
  });

  it('text that cannot be saved is a change too', async () => {
    await open();
    await type('Title', '');
    await press('Cancel');
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('reloading the page asks only when something changed', async () => {
    await open();
    const leave = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
    expect(leave()).toBe(false);
    await type('Title', 'Better');
    expect(leave()).toBe(true);
  });
});

describe('the cover for listening (plan 4.3 Task 8)', () => {
  const audio = () => screen.getByRole('img', { name: 'Current audiobook cover' });
  const saveAudioCover = vi.fn(async () => {});
  beforeEach(() => {
    saveAudioCover.mockClear();
    Object.assign((h.ctx as { services: object }).services, { saveAudioCover });
  });

  it('only a narrated ebook has one', async () => {
    await open();
    expect(screen.queryByText('Audiobook cover')).toBeNull();
  });

  it('is the book’s until one is chosen; each is sent by itself', async () => {
    bookForEdit.mockResolvedValue(loaded({ ebook: true, audioCover: { edited: false } }));
    await open();
    expect(audio()).toHaveAttribute('src', 'blob:shown');
    expect(reset('audiobook cover')).toBeDisabled();
    await press('Change audiobook cover');
    expect(screen.getByRole('dialog', { name: 'Change audiobook cover' })).toBeVisible();
    await fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File(['x'], 'x.jpg')] } });
    await waitFor(() => expect(audio()).toHaveAttribute('src', 'blob:preview-1'));
    await press('Back');
    expect(cover()).toHaveAttribute('src', 'blob:shown');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change audiobook cover' })).toHaveFocus());
    await press('Save');
    await waitFor(() => expect(saveAudioCover).toHaveBeenCalledWith('rbw', jpeg(1)));
    expect(sent()).toEqual([[{}]]);
    await waitFor(() => expect(sheet()).toBeNull());
    expect(urls.size).toBe(0);
  });

  it('Reset shows the book’s cover, also one that was just chosen', async () => {
    coverUrls.set({ rbw: 'blob:shown', 'rbw!audio': 'blob:heard' });
    bookForEdit.mockResolvedValue(loaded({ ebook: true, audioCover: { edited: true } }));
    await open();
    expect(audio()).toHaveAttribute('src', 'blob:heard');
    await press('Reset audiobook cover');
    expect(audio()).toHaveAttribute('src', 'blob:shown');
    await choose();
    await waitFor(() => expect(audio()).toHaveAttribute('src', 'blob:preview-1'));
    await press('Save');
    await waitFor(() => expect(saveAudioCover).toHaveBeenCalledWith('rbw', null));
    expect(sent()).toEqual([[{}, jpeg(1)]]);
  });
});

describe('cover', () => {
  it('a chosen image is only shown until Save, then sent', async () => {
    await open();
    expect(reset('cover')).toBeDisabled();
    await choose();
    await waitFor(() => expect(cover()).toHaveAttribute('src', 'blob:preview-1'));
    expect(reset('cover')).toBeEnabled();
    expect(saveBookEdit).not.toHaveBeenCalled();
    await press('Save');
    expect(sent()).toEqual([[{}, jpeg(1)]]);
    await waitFor(() => expect(sheet()).toBeNull());
    expect(urls.size).toBe(0);
  });

  it('Reset drops the chosen image; with no edited cover there is nothing to send', async () => {
    await open();
    await choose();
    await waitFor(() => expect(reset('cover')).toBeEnabled());
    await press('Reset cover');
    expect(cover()).toHaveAttribute('src', 'blob:shown');
    expect(urls.size).toBe(0);
    await press('Cancel');
    expect(confirm).not.toHaveBeenCalled();
  });

  it('Reset of an edited cover shows the original and sends null', async () => {
    bookForEdit.mockResolvedValue(loaded({ coverEdited: true }));
    await open();
    await press('Reset cover');
    await waitFor(() => expect(cover()).toHaveAttribute('src', 'blob:preview-1'));
    expect(originalCover).toHaveBeenCalledWith('rbw');
    expect(reset('cover')).toBeDisabled();
    await press('Cancel');
    expect(confirm).toHaveBeenCalledTimes(1);
    await press('Save');
    expect(sent()).toEqual([[{ cover: null }]]);
  });

  it('an image that cannot be opened says so and changes nothing', async () => {
    await open();
    await choose();
    await waitFor(() => expect(cover()).toHaveAttribute('src', 'blob:preview-1'));
    prepareCover.mockRejectedValueOnce(new Error('no'));
    await choose('notes.jpg');
    expect(await screen.findByRole('alert')).toHaveTextContent("That image can't be opened. Try a JPG or PNG.");
    expect(cover()).toHaveAttribute('src', 'blob:preview-1');
    await choose();
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });

  it('the same file can be chosen again after a Reset, also while it was being prepared', async () => {
    prepareCover.mockReturnValue(new Promise(() => {}));
    await open();
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
    const cleared = vi.fn();
    Object.defineProperty(input, 'value', { configurable: true, set: cleared });
    await choose();
    expect(cleared).toHaveBeenCalledWith(''); // or the browser sees no change the next time
    expect(prepareCover).toHaveBeenCalledTimes(1);
  });

  it('an image that cannot be opened leaves the original, though it was still loading', async () => {
    bookForEdit.mockResolvedValue(loaded({ coverEdited: true }));
    const done: Array<(b: Blob) => void> = [];
    originalCover.mockImplementation(() => new Promise((r) => done.push(r)));
    await open();
    await press('Reset cover');
    prepareCover.mockRejectedValueOnce(new Error('no'));
    await choose('notes.jpg');
    await screen.findByRole('alert');
    done.forEach((d) => d(new Blob(['original'])));
    await waitFor(() => expect(cover()).toHaveAttribute('src', expect.stringMatching(/^blob:preview-/)));
    expect(urls.size).toBe(1);
    await press('Save');
    expect(sent()).toEqual([[{ cover: null }]]);
  });

  it('Save waits for the image, and the last one chosen wins', async () => {
    const done: Array<(v: unknown) => void> = [];
    prepareCover.mockImplementation(() => new Promise((r) => done.push(r)));
    await open();
    await choose('first.png');
    await choose('second.png');
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    done[0]!(jpeg(1));
    await new Promise((r) => setTimeout(r));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    done[1]!(jpeg(2));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    await press('Save');
    expect(sent()).toEqual([[{}, jpeg(2)]]);
  });

  it('an image that is ready after the sheet closed leaves nothing behind', async () => {
    let done!: (v: unknown) => void;
    prepareCover.mockReturnValue(new Promise((r) => (done = r)));
    await open();
    await choose();
    confirm.mockReturnValue(true);
    await press('Cancel');
    expect(confirm).toHaveBeenCalledTimes(1); // it is a change already
    done(jpeg(1));
    await new Promise((r) => setTimeout(r));
    expect(urls.size).toBe(0);
  });
});

it('without chapters the chapter row is off and has no count', async () => {
  bookForEdit.mockResolvedValue(loaded({ chapters: null }));
  await open();
  const row = screen.getByRole('button', { name: /Chapter names/ });
  expect(row).toBeDisabled();
  expect(within(row).queryByText(/chapters$/)).toBeNull();
});
