/**
 * Stream proxy for the service worker (plan Task 11 + Addendum A10).
 *
 * Two URL shapes, both absolute under the app base path (`import.meta.env.BASE_URL`):
 *   <base>stream/<fileId>?ext=<ext>&size=<bytes>  → proxy to Drive, forwarding Range
 *   …&at=<n>&size=<n>                             → a sound inside an EPUB (plan 4.3): that piece of the file, as if
 *                                                   it were a file of its own; with &packed=<n> it is unpacked first
 *   <base>local/<bookId>/<fileId>?ext=<ext>       → serve an OPFS blob, ranged via blob.slice
 *
 * Pure Request/Response in, Request/Response out — no service-worker globals — so it
 * is unit-testable in node and importable from sw.ts. The `size` query param exists
 * because Drive does not always return a readable `Content-Range` on 206s; A10 says
 * to synthesize one from the request Range and the file size when it is missing.
 */

export interface StreamDeps {
  getToken(force?: boolean): Promise<string>;
  fetch: typeof fetch;
  openLocal(bookId: string, fileId: string): Promise<Blob | null>;
}

const DRIVE_MEDIA_URL = 'https://www.googleapis.com/drive/v3/files/';

/** Addendum A10 content-type map, keyed by lowercased extension. */
const CONTENT_TYPES: { [ext: string]: string | undefined } = {
  mp3: 'audio/mpeg',
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  wav: 'audio/wav',
};

export function contentTypeForExt(ext: string): string | undefined {
  return CONTENT_TYPES[ext.toLowerCase()];
}

/**
 * Plan 1.2 Task 14 (m11): only this app's own `<base>stream/` and
 * `<base>local/` URLs are proxied; anything else (another origin, another
 * app under the same origin, an asset path that merely contains "/stream/")
 * falls through.
 */
export function isProxiedRequest(url: URL, origin: string, base: string): boolean {
  if (url.origin !== origin) return false;
  return url.pathname.startsWith(`${base}stream/`) || url.pathname.startsWith(`${base}local/`);
}

export async function handleStream(req: Request, deps: StreamDeps): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;

  const streamAt = path.indexOf('/stream/');
  if (streamAt !== -1) {
    const fileId = path.slice(streamAt + '/stream/'.length);
    if (!fileId) return new Response(null, { status: 404 });
    return proxyDrive(req, url, fileId, deps);
  }

  const localAt = path.indexOf('/local/');
  if (localAt !== -1) {
    const rest = path.slice(localAt + '/local/'.length);
    const slash = rest.indexOf('/');
    if (slash <= 0 || slash === rest.length - 1) return new Response(null, { status: 404 });
    const bookId = rest.slice(0, slash);
    const fileId = rest.slice(slash + 1);
    return serveLocal(req, deps, bookId, fileId, url.searchParams.get('ext') ?? '');
  }

  return new Response(null, { status: 404 });
}

/** One forced refresh and one retry when the page's token is stale (Review Focus 1). */
async function askDrive(fileId: string, range: string | null, deps: StreamDeps): Promise<Response> {
  const once = async (token: string): Promise<Response> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (range) headers.Range = range;
    // Call fetch on its own, not as `deps.fetch(...)`: native fetch throws
    // "Illegal invocation" when `this` is another object.
    const fetchFn = deps.fetch;
    return fetchFn(`${DRIVE_MEDIA_URL}${encodeURIComponent(fileId)}?alt=media`, { headers });
  };
  const res = await once(await deps.getToken());
  return res.status === 401 ? once(await deps.getToken(true)) : res;
}

/** A packed sound is unpacked whole, in memory: no larger than this, packed and unpacked. */
export const MOST_PACKED = 64 * 1024 * 1024;
const MOST_UNPACKED = 2 * MOST_PACKED;
/** The one that plays, and the one after or before it. */
const MOST_KEPT = 2;
const unpacked = new Map<string, Promise<Blob>>();

const whole = (value: string | null): number | null => (value !== null && /^\d{1,15}$/.test(value) ? Number(value) : null);

/** A sound inside an EPUB. Where it lies comes from the book, so nothing but its own bytes is ever asked for. */
async function proxyInside(req: Request, url: URL, fileId: string, deps: StreamDeps): Promise<Response> {
  const query = url.searchParams;
  const at = whole(query.get('at'));
  const size = whole(query.get('size'));
  const packed = query.has('packed') ? whole(query.get('packed')) : undefined;
  if (at === null || !size || packed === null || packed === 0) return new Response(null, { status: 400 });

  const headers = new Headers({ 'Accept-Ranges': 'bytes' });
  headers.set('Content-Type', contentTypeForExt(query.get('ext') ?? '') ?? 'application/octet-stream');
  const range = req.headers.get('Range');
  const piece = range ? parseRange(range, size) : { start: 0, end: size - 1 };
  if (!piece) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  const { start, end } = piece;
  headers.set('Content-Length', String(end - start + 1));
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  const status = range ? 206 : 200;

  if (packed !== undefined) {
    if (packed > MOST_PACKED || size > MOST_UNPACKED) return new Response(null, { status: 413 });
    const blob = await unpack(fileId, { at, size, packed }, deps);
    return blob instanceof Response ? blob : new Response(blob.slice(start, end + 1), { status, headers });
  }
  const res = await askDrive(fileId, `bytes=${at + start}-${at + end}`, deps);
  if (!res.ok) return res;
  // A 200 is the whole EPUB.
  return res.status === 206 ? new Response(res.body, { status, headers }) : new Response(null, { status: 502 });
}

/** Two requests for one sound wait for the same answer. */
async function unpack(fileId: string, { at, size, packed }: { at: number; size: number; packed: number }, deps: StreamDeps): Promise<Blob | Response> {
  const key = `${fileId}/${at}/${packed}/${size}`;
  let failed: Response | null = null;
  let blob = unpacked.get(key);
  unpacked.delete(key);
  blob ??= (async () => {
    const res = await askDrive(fileId, `bytes=${at}-${at + packed - 1}`, deps);
    if (res.status !== 206 || !res.body) {
      failed = res.ok ? new Response(null, { status: 502 }) : res;
      throw new Error('not given');
    }
    const parts: Array<Uint8Array<ArrayBuffer>> = [];
    let length = 0;
    const reader = res.body.pipeThrough(new DecompressionStream('deflate-raw') as ReadableWritablePair<Uint8Array<ArrayBuffer>, Uint8Array>).getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > size) {
        void reader.cancel().catch(() => {});
        throw new Error('longer than it says');
      }
      parts.push(value);
    }
    if (length !== size) throw new Error('shorter than it says');
    return new Blob(parts);
  })();
  // Last in the list: used last.
  unpacked.set(key, blob);
  while (unpacked.size > MOST_KEPT) unpacked.delete(unpacked.keys().next().value!);
  try {
    return await blob;
  } catch {
    if (unpacked.get(key) === blob) unpacked.delete(key);
    return failed ?? new Response(null, { status: 502 });
  }
}

async function proxyDrive(
  req: Request,
  url: URL,
  fileId: string,
  deps: StreamDeps,
): Promise<Response> {
  const ext = url.searchParams.get('ext') ?? '';
  const size = url.searchParams.get('size');
  if (url.searchParams.has('at')) return proxyInside(req, url, fileId, deps);
  const range = req.headers.get('Range');

  const res = await askDrive(fileId, range, deps);
  if (!res.ok) return res;

  const headers = new Headers();
  const contentRange = res.headers.get('Content-Range');
  if (contentRange) {
    headers.set('Content-Range', contentRange);
  } else if (res.status === 206 && size) {
    const synthesized = synthesizeContentRange(range, Number(size));
    if (synthesized) headers.set('Content-Range', synthesized);
  }
  const contentLength = res.headers.get('Content-Length');
  if (contentLength) headers.set('Content-Length', contentLength);
  headers.set('Accept-Ranges', res.headers.get('Accept-Ranges') ?? 'bytes');

  const contentType = contentTypeForExt(ext);
  if (contentType) {
    headers.set('Content-Type', contentType);
  } else {
    const driveType = res.headers.get('Content-Type');
    if (driveType) headers.set('Content-Type', driveType);
  }
  return new Response(res.body, { status: res.status, headers });
}

async function serveLocal(
  req: Request,
  deps: StreamDeps,
  bookId: string,
  fileId: string,
  ext: string,
): Promise<Response> {
  const blob = await deps.openLocal(bookId, fileId);
  if (!blob) return new Response(null, { status: 404 });

  const headers = new Headers();
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Content-Type', contentTypeForExt(ext) ?? 'application/octet-stream');

  const range = req.headers.get('Range');
  if (!range) {
    headers.set('Content-Length', String(blob.size));
    return new Response(blob, { status: 200, headers });
  }

  const parsed = parseRange(range, blob.size);
  if (!parsed) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${blob.size}` } });
  }
  const { start, end } = parsed;
  const slice = blob.slice(start, end + 1);
  headers.set('Content-Range', `bytes ${start}-${end}/${blob.size}`);
  headers.set('Content-Length', String(slice.size));
  return new Response(slice, { status: 206, headers });
}

/** Parses `bytes=START-[END]` / `bytes=-SUFFIX` against a known total size. */
function parseRange(header: string, total: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix <= 0 || total === 0) return null;
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(m[1]);
  if (start >= total) return null;
  const end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  return { start, end };
}

/** A10: build a `Content-Range` from the request Range and the file size. */
function synthesizeContentRange(rangeHeader: string | null, size: number): string | null {
  if (!rangeHeader) return null;
  const parsed = parseRange(rangeHeader, size);
  if (!parsed) return null;
  return `bytes ${parsed.start}-${parsed.end}/${size}`;
}