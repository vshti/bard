/**
 * Plan 4.1 Task 8: covers from openlibrary.org, looked for only when the listener asks. It is asked without cookies and
 * is not told which page asks. What it answers was written by anyone: text is only ever shown as text, and an id is a
 * number before it gets into an address.
 */
export interface FoundCover {
  id: number;
  title: string;
  author?: string;
  year?: number;
  /** To look at. */
  thumbUrl: string;
  /** To keep. */
  imageUrl: string;
}

/** Open Library has no picture where it said there was one. */
export class NoPictureError extends Error {
  constructor() {
    super('no picture');
    this.name = 'NoPictureError';
  }
}

/** Some results have no cover, or one that came before. */
const ASKED = 24;
const KEPT = 12;
const LONGEST_TEXT = 200;
const MOST_BYTES = 10 * 1024 * 1024;
/** Its search can take long. */
const SEARCH_MS = 20_000;
const PICTURE_MS = 30_000;

/** Runs with a signal that ends it after `ms`, or when `outer` does. */
async function limited<T>(ms: number, outer: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  outer?.throwIfAborted();
  const own = new AbortController();
  const stop = (): void => own.abort();
  outer?.addEventListener('abort', stop);
  const timer = setTimeout(stop, ms);
  try {
    return await run(own.signal);
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener('abort', stop);
  }
}

const request = (signal: AbortSignal): RequestInit => ({ credentials: 'omit', referrerPolicy: 'no-referrer', signal });

/** On one line, and without the characters that turn the direction of what follows. */
function textOf(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .slice(0, 10 * LONGEST_TEXT)
    .replace(/[\p{Cc}\s\u202a-\u202e\u2066-\u2069]+/gu, ' ')
    .trim()
    .slice(0, LONGEST_TEXT);
}

function coverOf(doc: unknown): FoundCover | null {
  const { cover_i: id, title, author_name: authors, first_publish_year: year } = (doc ?? {}) as Record<string, unknown>;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null;
  const author = Array.isArray(authors) ? textOf(authors[0]) : '';
  return {
    id,
    title: textOf(title) || 'Untitled',
    ...(author ? { author } : {}),
    ...(Number.isSafeInteger(year) ? { year: year as number } : {}),
    thumbUrl: `https://covers.openlibrary.org/b/id/${id}-M.jpg`,
    imageUrl: `https://covers.openlibrary.org/b/id/${id}-L.jpg`,
  };
}

/** Rejects when there is no answer, or none that can be read. */
export function findCovers(query: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<FoundCover[]> {
  const words = encodeURIComponent(query.trim());
  const url = `https://openlibrary.org/search.json?q=${words}&fields=cover_i,title,author_name,first_publish_year&limit=${ASKED}`;
  return limited(SEARCH_MS, signal, async (ends) => {
    const res = await fetchFn(url, request(ends));
    if (!res.ok) throw new Error(`Open Library answered ${res.status}`);
    const docs = ((await res.json()) as { docs?: unknown } | null)?.docs;
    if (!Array.isArray(docs)) throw new Error('Open Library answered without results');
    const found = new Map<number, FoundCover>();
    for (const doc of docs) {
      const cover = coverOf(doc);
      if (cover && !found.has(cover.id) && found.size < KEPT) found.set(cover.id, cover);
    }
    return [...found.values()];
  });
}

/** The whole answer, but never more than `MOST_BYTES` of it, whatever its size is said to be. */
async function bytesOf(res: Response): Promise<Uint8Array<ArrayBuffer>[]> {
  const reader = res.body?.getReader();
  if (!reader) return [];
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = Number(res.headers.get('content-length')) || 0;
  for (let read = 0; size <= MOST_BYTES; size = read) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
    read += value.byteLength;
  }
  await reader.cancel();
  throw new Error('the picture is too large');
}

/**
 * The picture to keep. Rejects with `NoPictureError` when there is none, and with the error of `fetch` when Bard may not
 * read it: that is up to the site, and to any other one it leads on to.
 */
export function fetchCover(c: FoundCover, fetchFn: typeof fetch, signal?: AbortSignal): Promise<Blob> {
  return limited(PICTURE_MS, signal, async (ends) => {
    const res = await fetchFn(c.imageUrl, request(ends));
    if (res.status === 404) throw new NoPictureError();
    if (!res.ok) throw new Error(`Open Library answered ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) throw new NoPictureError();
    const image = new Blob(await bytesOf(res), { type });
    if (image.size === 0) throw new NoPictureError();
    return image;
  });
}

/** Google's picture search, to open in the browser. */
export function webSearchUrl(title: string, author: string, kind: 'book' | 'audiobook'): string {
  const words = [title.trim(), author.trim(), `${kind} cover`].filter(Boolean).join(' ');
  return `https://www.google.com/search?udm=2&q=${encodeURIComponent(words)}`;
}
