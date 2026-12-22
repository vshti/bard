/**
 * Stream proxy for the service worker (plan Task 11 + Addendum A10).
 *
 * Two URL shapes, both absolute under the app base path (`import.meta.env.BASE_URL`):
 *   <base>stream/<fileId>?ext=<ext>&size=<bytes>  → proxy to Drive, forwarding Range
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
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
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

async function proxyDrive(
  req: Request,
  url: URL,
  fileId: string,
  deps: StreamDeps,
): Promise<Response> {
  const ext = url.searchParams.get('ext') ?? '';
  const size = url.searchParams.get('size');
  const range = req.headers.get('Range');

  const driveFetch = async (token: string): Promise<Response> => {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
    if (range) headers.Range = range;
    // Call fetch on its own, not as `deps.fetch(...)`: native fetch throws
    // "Illegal invocation" when `this` is another object.
    const fetchFn = deps.fetch;
    return fetchFn(`${DRIVE_MEDIA_URL}${encodeURIComponent(fileId)}?alt=media`, { headers });
  };

  let token = await deps.getToken();
  let res = await driveFetch(token);
  if (res.status === 401) {
    // Review Focus 1: the page's token may be stale; force one refresh and retry once.
    token = await deps.getToken(true);
    res = await driveFetch(token);
  }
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