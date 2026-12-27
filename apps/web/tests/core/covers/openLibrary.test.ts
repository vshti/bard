/** Plan 4.1 Task 8: looking for a cover on openlibrary.org, whose answers can hold anything. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchCover, findCovers, NoPictureError, webSearchUrl, type FoundCover } from '../../../src/core/covers/openLibrary';

afterEach(() => vi.useRealTimers());

const json = (body: unknown, init?: ResponseInit) => new Response(JSON.stringify(body), init);
const doc = (cover_i: unknown, over: Record<string, unknown> = {}) => ({ cover_i, title: `Book ${String(cover_i)}`, ...over });
const answering = (answer: () => Response | Promise<Response>) => vi.fn<typeof fetch>(async () => answer());
const find = (docs: unknown[]) => findCovers('x', answering(() => json({ docs })));
/** Rejects once it is called off, as `fetch` does. */
const silent = () =>
  vi.fn<typeof fetch>((_url, init) => new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))));

const COVER: FoundCover = {
  id: 7,
  title: 'T',
  thumbUrl: 'https://covers.openlibrary.org/b/id/7-M.jpg',
  imageUrl: 'https://covers.openlibrary.org/b/id/7-L.jpg',
};

describe('findCovers', () => {
  it('sends the words typed and nothing else: no cookies, no page it came from', async () => {
    const fetchFn = answering(() => json({ docs: [] }));
    await findCovers('  Dune & “Messiah” #2 ', fetchFn);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    const [url, init] = fetchFn.mock.calls[0]!;
    expect(url).toBe(
      `https://openlibrary.org/search.json?q=${encodeURIComponent('Dune & “Messiah” #2')}&fields=cover_i,title,author_name,first_publish_year&limit=24`,
    );
    expect(init).toEqual({ credentials: 'omit', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) });
  });

  it('gives title, author, year and the addresses of the pictures', async () => {
    expect(await find([doc(12, { title: 'Dune', author_name: ['Frank Herbert', 'B'], first_publish_year: 1965 })])).toEqual([
      {
        id: 12,
        title: 'Dune',
        author: 'Frank Herbert',
        year: 1965,
        thumbUrl: 'https://covers.openlibrary.org/b/id/12-M.jpg',
        imageUrl: 'https://covers.openlibrary.org/b/id/12-L.jpg',
      },
    ]);
  });

  it('drops results without a cover and the same cover again, and keeps twelve', async () => {
    const found = await find([doc(undefined), doc(1), doc(1, { title: 'Again' }), null, 'x', ...Array.from({ length: 20 }, (_, i) => doc(i + 2))]);
    expect(found.map((c) => c.id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(found[0]!.title).toBe('Book 1');
  });

  it('only a positive whole number gets into an address', async () => {
    expect(await find([-1, 0, 1.5, '3', '../../x', 1e30, NaN, {}, [4], true].map((id) => doc(id)))).toEqual([]);
  });

  it('text is of a sensible length and on one line; what is no text or year is left out', async () => {
    const [long, odd] = await find([
      doc(1, { title: ` ${'a'.repeat(5000)}`, author_name: ['Two\n\u0000 lines\u202e'] }),
      doc(2, { title: { x: 1 }, author_name: 'Not a list', first_publish_year: '1999' }),
    ]);
    expect(long!.title).toHaveLength(200);
    expect(long!.author).toBe('Two lines');
    expect(odd).toEqual({ id: 2, title: 'Untitled', thumbUrl: expect.any(String), imageUrl: expect.any(String) });
  });

  it.each([
    ['an error answer', () => json({}, { status: 503 })],
    ['a page that is no JSON', () => new Response('<html>')],
    ['JSON without results', () => json({ error: 'x' })],
    ['null', () => json(null)],
  ])('%s is an error, not an empty result', async (_name, answer) => {
    await expect(findCovers('x', answering(answer))).rejects.toThrow();
  });

  it('it is called off by the signal, also one that was off before', async () => {
    const off = new AbortController();
    const finding = findCovers('x', silent(), off.signal);
    off.abort();
    await expect(finding).rejects.toThrow('aborted');
    const fetchFn = silent();
    await expect(findCovers('x', fetchFn, off.signal)).rejects.toThrow();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('without an answer it ends by itself', async () => {
    vi.useFakeTimers();
    const ended = expect(findCovers('x', silent())).rejects.toThrow('aborted');
    await vi.advanceTimersByTimeAsync(20_000);
    await ended;
  });
});

describe('fetchCover', () => {
  const picture = (bytes: number, headers: Record<string, string> = {}) =>
    new Response(new Uint8Array(bytes), { headers: { 'content-type': 'image/jpeg', ...headers } });

  it('gets the large picture, without cookies and referrer', async () => {
    const fetchFn = answering(() => picture(5000));
    const blob = await fetchCover(COVER, fetchFn);
    expect([blob.size, blob.type]).toEqual([5000, 'image/jpeg']);
    expect(fetchFn.mock.calls).toEqual([[COVER.imageUrl, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: expect.any(AbortSignal) }]]);
  });

  it('a refused answer, as of the host it leads on to, stays the error of `fetch`', async () => {
    const refused = new TypeError('Failed to fetch');
    await expect(fetchCover(COVER, vi.fn(async () => Promise.reject(refused)))).rejects.toBe(refused);
  });

  it.each([
    ['nothing there', () => new Response('', { status: 404, headers: { 'content-type': 'image/jpeg' } })],
    ['a page', () => new Response('<html>', { headers: { 'content-type': 'text/html' } })],
    ['no bytes', () => picture(0)],
  ])('%s: there is no picture', async (_name, answer) => {
    await expect(fetchCover(COVER, answering(answer))).rejects.toBeInstanceOf(NoPictureError);
  });

  it('an error of the site does not mean that there is none', async () => {
    const error = await fetchCover(COVER, answering(() => new Response('', { status: 503 }))).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NoPictureError);
  });

  it('more than 10 MB is not read, whether it says so or not', async () => {
    const MB = 1024 * 1024;
    let read = 0;
    let stopped = false;
    const endless = () =>
      new ReadableStream<Uint8Array>({
        pull: (c) => {
          read += MB;
          c.enqueue(new Uint8Array(MB));
        },
        cancel: () => {
          stopped = true;
        },
      });
    const headers = { 'content-type': 'image/jpeg' };
    await expect(fetchCover(COVER, answering(() => new Response(endless(), { headers })))).rejects.toThrow('too large');
    expect([stopped, read <= 13 * MB]).toEqual([true, true]);
    read = 0;
    await expect(fetchCover(COVER, answering(() => new Response(endless(), { headers: { ...headers, 'content-length': String(11 * MB) } })))).rejects.toThrow('too large');
    expect(read).toBeLessThanOrEqual(MB);
    expect((await fetchCover(COVER, answering(() => picture(10 * MB)))).size).toBe(10 * MB);
  });

  it('it is called off by the signal', async () => {
    const off = new AbortController();
    const getting = fetchCover(COVER, silent(), off.signal);
    off.abort();
    await expect(getting).rejects.toThrow('aborted');
  });
});

describe('webSearchUrl', () => {
  it('opens a picture search with title, author and the kind of cover', () => {
    const query = (...args: Parameters<typeof webSearchUrl>) => {
      const url = new URL(webSearchUrl(...args));
      expect([url.origin, url.pathname, url.searchParams.get('udm')]).toEqual(['https://www.google.com', '/search', '2']);
      return url.searchParams.get('q');
    };
    expect(query('Q&A #1', ' Vikas Swarup', 'audiobook')).toBe('Q&A #1 Vikas Swarup audiobook cover');
    expect(query('Tidewater', '', 'book')).toBe('Tidewater book cover');
  });
});
