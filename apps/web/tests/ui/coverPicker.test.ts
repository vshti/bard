// @vitest-environment jsdom
/**
 * Plan 4.1 Task 8: the ways to another cover in the Edit book sheet. The real app services run, over a made-up network;
 * `prepareCover` is a stub, as jsdom draws no pictures. The layout is in e2e/editBook.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { createServices, type BookForEdit } from '../../src/app/services';
import { closeTopLayer } from '../../src/ui/openLayers';
import { coverUrls, library, type AppContext } from '../../src/ui/stores/app';
import EditBookSheet from '../../src/ui/components/edit/EditBookSheet.svelte';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const loaded = (over: Partial<BookForEdit> = {}): BookForEdit => ({
  ebook: false,
  title: { original: 'Ribbonwood', current: 'Ribbonwood' },
  author: { original: 'Ann Author', current: 'Ann Author' },
  series: { original: null, current: null },
  seriesIndex: { original: null, current: null },
  details: { description: { file: null, own: null }, narrator: { file: null, own: null }, genres: { file: null, own: null }, moods: { file: null, own: null }, year: { file: null, own: null } },
  coverEdited: false,
  seriesOptions: [],
  chapters: [],
  onlyChapter: null,
  ...over,
});

const textOf = (blob: Blob): Promise<string> =>
  new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.readAsText(blob);
  });

/** A request that waits for its answer, or for being called off. */
interface Asked {
  url: string;
  init: RequestInit;
  answer(r: Response): void;
  fail(): void;
}
let asked: Asked[];
let saveBookEdit: ReturnType<typeof vi.fn>;
let bookForEdit: ReturnType<typeof vi.fn>;
let onClose: ReturnType<typeof vi.fn>;
const logged = vi.fn();

beforeEach(() => {
  asked = [];
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      asked.push({ url, init, answer: resolve, fail: () => reject(new TypeError('Failed to fetch')) });
    }),
  );
  vi.stubGlobal('confirm', vi.fn(() => true));
  for (const name of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, name).mockImplementation(logged);
  let n = 0;
  Object.assign(URL, { createObjectURL: () => `blob:preview-${++n}`, revokeObjectURL: () => {} });
  saveBookEdit = vi.fn(async () => {});
  bookForEdit = vi.fn(async () => loaded());
  onClose = vi.fn();
  const ctx = {
    // What it makes of a picture says which one it was.
    prepareCover: vi.fn(async (file: Blob) => {
      const text = await textOf(file);
      if (text === 'not a picture') throw new Error('no');
      return { mime: 'image/jpeg', data: new TextEncoder().encode(text) };
    }),
    local: { get: async () => undefined },
  };
  h.ctx = Object.assign(ctx, {
    services: { ...createServices(ctx as unknown as AppContext), bookForEdit, saveBookEdit, originalCover: async () => new Blob(['original']) },
  });
  library.set({ rootId: 'root', books: {}, series: {}, top: [] });
  coverUrls.set({ rbw: 'blob:shown' });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  expect(logged).not.toHaveBeenCalled();
});

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const field = () => screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a cover' });
const cover = () => screen.getByRole('img', { name: 'Current cover' }).getAttribute('src');
const alert = () => screen.findByRole('alert');
const file = (text: string, type = 'image/png') => new File([text], 'x', { type });
const picture = (text: string) => new Response(text, { headers: { 'content-type': 'image/jpeg' } });
const fromDevice = (text: string) => fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file(text)] } });
const settle = () => new Promise((r) => setTimeout(r));
/** Ctrl+V. */
const paste = (...files: File[]) => fireEvent(document.activeElement ?? document.body, Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: { files } }));
const clipboard = (read: () => Promise<unknown>) => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { read } });
const results = (...ids: number[]) =>
  new Response(JSON.stringify({ docs: ids.map((id) => ({ cover_i: id, title: `Book ${id}`, author_name: ['Ann Author'], first_publish_year: 1990 + id })) }));

async function open(over: Partial<BookForEdit> = {}) {
  bookForEdit.mockResolvedValue(loaded(over));
  const shown = render(EditBookSheet, { props: { bookId: 'rbw', onClose } });
  await fireEvent.click(await screen.findByRole('button', { name: 'Change cover' }));
  return shown;
}
async function search(...ids: number[]) {
  await press('Search');
  asked.at(-1)!.answer(results(...ids));
  await screen.findByRole('button', { name: `Book ${ids[0]}, Ann Author, ${1990 + ids[0]!}` });
}
/** Saves, and says which picture was sent. */
async function saved(): Promise<string | undefined> {
  await waitFor(() => expect(button('Save')).toBeEnabled());
  await press('Save');
  const image = saveBookEdit.mock.calls.at(-1)?.[2] as { data: Uint8Array } | undefined;
  return image && new TextDecoder().decode(image.data);
}

describe('finding one', () => {
  it('nothing is sent before Enter or the button, and then only the words in the field', async () => {
    await open();
    expect(field()).toHaveValue('Ribbonwood Ann Author');
    expect(screen.getByText('Bard sends these words to openlibrary.org.')).toBeInTheDocument();
    await fireEvent.input(field(), { target: { value: 'ribbon wood' } });
    await settle();
    expect(asked).toEqual([]);
    await press('Search');
    expect(asked.map((a) => new URL(a.url).searchParams.get('q'))).toEqual(['ribbon wood']);
    expect(asked[0]!.init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    await fireEvent.input(field(), { target: { value: '  ' } });
    await press('Search');
    expect(asked).toHaveLength(1);
  });

  it('the button has the focus, so that no keyboard comes up', async () => {
    await open();
    expect(button('Search')).toHaveFocus();
  });

  it('the results are buttons with title, author and year; their pictures tell nobody where they are shown', async () => {
    await open();
    await press('Search');
    expect(screen.getAllByText('Searching…').length).toBeGreaterThan(0);
    asked[0]!.answer(results(1, 2));
    await screen.findByText('2 covers found');
    const all = within(screen.getByRole('list')).getAllByRole('button');
    expect(all.map((b) => b.getAttribute('aria-label'))).toEqual(['Book 1, Ann Author, 1991', 'Book 2, Ann Author, 1992']);
    const img = all[0]!.querySelector('img')!;
    expect(Object.fromEntries(['src', 'loading', 'referrerpolicy', 'alt', 'width', 'height', 'crossorigin'].map((a) => [a, img.getAttribute(a)]))).toEqual({
      src: 'https://covers.openlibrary.org/b/id/1-M.jpg',
      loading: 'lazy',
      referrerpolicy: 'no-referrer',
      alt: '',
      width: '100',
      height: '150',
      crossorigin: null, // or the site would have to allow it
    });
  });

  it('text of a result is text', async () => {
    await open();
    await press('Search');
    asked[0]!.answer(new Response(JSON.stringify({ docs: [{ cover_i: 5, title: '<img src=x onerror=alert(1)>' }] })));
    const result = await screen.findByRole('button', { name: '<img src=x onerror=alert(1)>' });
    await fireEvent.error(result.querySelector('img')!); // the title in place of the picture
    expect(result).toHaveTextContent('<img src=x onerror=alert(1)>');
    expect(result.querySelector('img')).toBeNull();
  });

  it('an answer that comes after a newer search is dropped, and its request ended', async () => {
    await open();
    await press('Search');
    await fireEvent.input(field(), { target: { value: 'other' } });
    await press('Search');
    expect(asked[0]!.init.signal!.aborted).toBe(true);
    asked[1]!.answer(results(2));
    await screen.findByText('1 cover found');
    asked[0]!.answer(results(1));
    await settle();
    expect(screen.queryByRole('button', { name: /Book 1,/ })).toBeNull();
    expect(button(/Book 2,/)).toBeInTheDocument();
  });

  it('nothing found, no answer, and no connection are said, and the other ways still work', async () => {
    await open();
    await press('Search');
    asked[0]!.answer(results());
    await waitFor(() => expect(screen.getAllByText(/^No covers found\./).length).toBeGreaterThan(0));

    await press('Search');
    asked[1]!.answer(new Response('', { status: 500 }));
    expect(await alert()).toHaveTextContent("Open Library didn't answer.");
    await press('Search');
    expect(screen.queryByRole('alert')).toBeNull();
    asked[2]!.fail();
    expect(await alert()).toHaveTextContent("Open Library didn't answer.");

    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await press('Search');
    expect(await alert()).toHaveTextContent("You're offline. Connect to the internet to find a cover.");
    expect(asked).toHaveLength(3);
    const first = screen.getByRole('alert');
    await press('Search');
    await waitFor(() => expect(first).not.toBeInTheDocument()); // a new one, which is read out again
    expect(await alert()).toHaveTextContent("You're offline. Connect to the internet to find a cover.");
    await fromDevice('mine');
    expect(await saved()).toBe('mine');
  });
});

describe('choosing a result', () => {
  it('it shows as the cover, and Save stores it', async () => {
    await open();
    await search(1, 2);
    await press(/Book 2,/);
    expect(asked[1]!.url).toBe('https://covers.openlibrary.org/b/id/2-L.jpg');
    expect(button(/Book 2,/)).toHaveAttribute('aria-pressed', 'true');
    expect(button('Save')).toBeDisabled();
    expect(screen.getByText('Getting the picture…')).toBeInTheDocument();
    expect(cover()).toBe('blob:shown');
    asked[1]!.answer(picture('two'));
    await waitFor(() => expect(cover()).toBe('blob:preview-1'));
    expect(button(/Book 2,/)).toHaveAttribute('aria-pressed', 'true');
    expect(button(/Book 1,/)).toHaveAttribute('aria-pressed', 'false');
    expect(await saved()).toBe('two');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a picture that the site keeps to itself: the message, with a link that opens it elsewhere', async () => {
    await open();
    await search(3);
    await press(/Book 3,/);
    asked[1]!.fail();
    expect(await alert()).toHaveTextContent("This picture can't be saved from here. Open it, copy it, then choose Paste image.");
    const link = screen.getByRole('link', { name: 'Open the picture' });
    expect(['href', 'target', 'rel'].map((a) => link.getAttribute(a))).toEqual(['https://covers.openlibrary.org/b/id/3-L.jpg', '_blank', 'noopener noreferrer']);
    expect(button(/Book 3,/)).toHaveAttribute('aria-pressed', 'false');
    expect(cover()).toBe('blob:shown');
    expect(await saved()).toBeUndefined();
  });

  it.each([
    ['none there', () => new Response('', { status: 404 })],
    ['a single dot, or damaged', () => picture('not a picture')],
  ])('%s: it says that there is no picture, without a link to it', async (_name, answer) => {
    await open();
    await search(3);
    await press(/Book 3,/);
    asked[1]!.answer(answer());
    expect(await alert()).toHaveTextContent('There is no picture here. Choose another one.');
    expect(screen.queryByRole('link', { name: 'Open the picture' })).toBeNull();
  });

  it('without a connection it says that', async () => {
    await open();
    await search(3);
    await press(/Book 3,/);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    asked[1]!.fail();
    expect(await alert()).toHaveTextContent("You're offline. Connect to the internet to get this picture.");
  });

  it('a result that fails leaves the one chosen before', async () => {
    await open();
    await search(1, 2);
    await press(/Book 1,/);
    asked[1]!.answer(picture('one'));
    await waitFor(() => expect(cover()).toBe('blob:preview-1'));
    await press(/Book 2,/);
    asked[2]!.fail();
    await alert();
    expect(button(/Book 1,/)).toHaveAttribute('aria-pressed', 'true');
    expect(await saved()).toBe('one');
  });
});

describe('only the last choice counts', () => {
  const others: Array<[string, () => unknown, string | undefined]> = [
    ['another result', async () => { await press(/Book 2,/); asked.at(-1)!.answer(picture('two')); }, 'two'],
    ['From device', () => fromDevice('mine'), 'mine'],
    ['Ctrl+V', () => paste(file('pasted')), 'pasted'],
    ['Paste image', () => { clipboard(async () => [{ types: ['image/png'], getType: async () => file('pasted') }]); return press('Paste image'); }, 'pasted'],
    ['Reset', () => press('Reset cover'), undefined],
  ];
  it.each(others)('%s, while a result is still on its way', async (_name, choose, expected) => {
    await open({ coverEdited: true });
    await search(1, 2);
    await press(/Book 1,/);
    const slow = asked.at(-1)!;
    await choose();
    expect(slow.init.signal!.aborted).toBe(true);
    slow.answer(picture('one'));
    await settle();
    expect(await saved()).toBe(expected);
    expect(saveBookEdit).toHaveBeenCalledWith('rbw', expected ? {} : { cover: null }, ...(expected ? [expect.anything()] : []));
  });

  it('a clipboard that is slow to answer does not replace a later choice', async () => {
    let allow!: (items: unknown) => void;
    clipboard(() => new Promise((resolve) => (allow = resolve)));
    await open();
    await press('Paste image');
    await fromDevice('mine');
    allow([{ types: ['image/png'], getType: async () => file('pasted') }]);
    await settle();
    expect(await saved()).toBe('mine');
  });

  it('closing the sheet ends what is under way, and nothing happens after it', async () => {
    const { unmount } = await open();
    await search(1);
    await press('Search');
    const searching = asked.at(-1)!;
    unmount();
    expect(searching.init.signal!.aborted).toBe(true);

    await open();
    await search(1);
    await press(/Book 1,/);
    const getting = asked.at(-1)!;
    const { prepareCover } = h.ctx as { prepareCover: ReturnType<typeof vi.fn> };
    cleanup();
    expect(getting.init.signal!.aborted).toBe(true);
    getting.answer(picture('one'));
    await settle();
    expect(prepareCover).not.toHaveBeenCalled();
  });
});

describe('pasting', () => {
  const NONE = 'No picture to paste. Copy one first, or choose From device.';

  it('Paste image takes the picture among what was copied', async () => {
    clipboard(async () => [
      { types: ['text/plain'], getType: async () => new Blob(['text']) },
      { types: ['text/html', 'image/png'], getType: async (type: string) => file(type) },
    ]);
    await open();
    await press('Paste image');
    expect(await saved()).toBe('image/png');
  });

  it.each([
    ['text only', async () => [{ types: ['text/plain'], getType: async () => new Blob(['text']) }]],
    ['not allowed', async () => Promise.reject(new DOMException('no', 'NotAllowedError'))],
  ])('%s: the message, and nothing changes', async (_name, read) => {
    clipboard(read);
    await open();
    await press('Paste image');
    expect(await alert()).toHaveTextContent(NONE);
    expect(cover()).toBe('blob:shown');
  });

  it('a browser without a clipboard to read: the same message', async () => {
    await open();
    await press('Paste image');
    expect(await alert()).toHaveTextContent(NONE);
  });

  it('Ctrl+V works in the form as well, with a picture and with text', async () => {
    render(EditBookSheet, { props: { bookId: 'rbw', onClose } });
    const change = await screen.findByRole('button', { name: 'Change cover' });
    change.focus();
    await paste(file('pasted'));
    await waitFor(() => expect(cover()).toBe('blob:preview-1'));
    expect(button('Change cover')).toBeInTheDocument();
    await paste();
    expect(await alert()).toHaveTextContent(NONE);
    expect(button('From device')).toBeInTheDocument(); // which the message names
    expect(button('Search')).toHaveFocus();
    expect(await saved()).toBe('pasted');
  });

  it('Ctrl+V into a field is left to the field', async () => {
    await open();
    field().focus();
    expect(await paste(file('pasted'))).toBe(true); // not prevented
    await settle();
    expect(cover()).toBe('blob:shown');
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('the view', () => {
  it('Search the web opens a picture search outside Bard, for the kind of book and with the title as it is typed', async () => {
    const link = () => screen.getByRole('link', { name: 'Search the web' });
    const { unmount } = await open();
    expect(new URL(link().getAttribute('href')!).searchParams.get('q')).toBe('Ribbonwood Ann Author audiobook cover');
    expect([link().getAttribute('target'), link().getAttribute('rel')]).toEqual(['_blank', 'noopener noreferrer']);
    unmount();
    bookForEdit.mockResolvedValue(loaded({ ebook: true }));
    render(EditBookSheet, { props: { bookId: 'rbw', onClose } });
    await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: 'Tidewater' } });
    await press('Change cover');
    expect(new URL(link().getAttribute('href')!).searchParams.get('q')).toBe('Tidewater Ann Author book cover');
  });

  it('an ebook has no chapter names, and its cover is tall', async () => {
    bookForEdit.mockResolvedValue(loaded({ ebook: true }));
    render(EditBookSheet, { props: { bookId: 'rbw', onClose } });
    expect(await screen.findByRole('img', { name: 'Current cover' })).toHaveClass('tall');
    expect(screen.queryByRole('button', { name: /Chapter names/ })).toBeNull();
  });

  it.each([
    ['Back', () => press('Back')],
    ['the cross', () => press('Close')],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ["Android's Back", () => closeTopLayer()],
  ])('%s goes back to the form and keeps the choice', async (_name, leave) => {
    await open();
    await fromDevice('mine');
    await waitFor(() => expect(cover()).toBe('blob:preview-1'));
    await press('Paste image');
    await alert();
    await leave();
    await waitFor(() => expect(button('Change cover')).toHaveFocus());
    expect(screen.queryByRole('alert')).toBeNull(); // it was about that view
    expect(onClose).not.toHaveBeenCalled();
    expect(cover()).toBe('blob:preview-1');
    expect(await saved()).toBe('mine');
  });

  it.each([false, true])('Back while a picture is on its way calls it off, so that Save works in the form (after Reset: %s)', async (reset) => {
    await open({ coverEdited: true });
    await search(1);
    if (reset) fireEvent.click(button('Reset cover'));
    await press(/Book 1,/);
    const slow = asked.at(-1)!;
    await press('Back');
    expect(slow.init.signal!.aborted).toBe(true);
    expect(button('Save')).toBeEnabled();
    slow.answer(picture('one'));
    await settle();
    expect(cover()).toBe(reset ? 'blob:preview-1' : 'blob:shown');
    await press('Save');
    expect(saveBookEdit.mock.calls).toEqual(reset ? [['rbw', { cover: null }]] : []);
  });

  it('Save with something wrong in the form shows the form', async () => {
    render(EditBookSheet, { props: { bookId: 'rbw', onClose } });
    await fireEvent.input(await screen.findByLabelText('Title'), { target: { value: '' } });
    await press('Change cover');
    await press('Save');
    await waitFor(() => expect(screen.getByLabelText('Title')).toHaveFocus());
    expect(screen.getByText('Enter a title.')).toBeInTheDocument();
    expect(saveBookEdit).not.toHaveBeenCalled();
  });

  it('in the Android app, where a page gets no picture from the clipboard, nothing speaks of pasting', async () => {
    (h.ctx as { backButton?: unknown }).backButton = {};
    await open();
    expect(screen.queryByRole('button', { name: 'Paste image' })).toBeNull();
    expect(button('From device')).toBeInTheDocument();
    await search(3);
    await press(/Book 3,/);
    asked[1]!.fail();
    expect(await alert()).toHaveTextContent("This picture can't be saved from here. Open it, save it to your phone, then choose From device.");
    expect(screen.getByRole('link', { name: 'Open the picture' })).toBeInTheDocument();
    button('From device').focus();
    await paste();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No picture to paste. Choose From device.'));
  });

  it('a page with changes asks before it is left, except in the Android app, where only links lead out', async () => {
    const leave = () => fireEvent(window, new Event('beforeunload', { cancelable: true }));
    await open();
    await fromDevice('mine');
    expect(await leave()).toBe(false);
    cleanup();
    (h.ctx as { backButton?: unknown }).backButton = {};
    await open();
    await fromDevice('mine');
    expect(await leave()).toBe(true);
  });
});
