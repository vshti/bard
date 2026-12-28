/** The reader's fonts (plan 4.2 Task 5): from the network once, then from this device. Their files never change. */
const CACHE = 'reader-fonts';

export function isFont(url: URL, origin: string, base: string): boolean {
  return url.origin === origin && url.pathname.startsWith(`${base}fonts/`) && url.pathname.endsWith('.woff2');
}

export async function handleFont(request: Request, caches: CacheStorage, fetcher: typeof fetch): Promise<Response> {
  // No room, or no storage at all: the font still shows while there is a connection.
  const cache = await caches.open(CACHE).catch(() => null);
  const kept = await cache?.match(request.url).catch(() => undefined);
  if (kept) return kept;
  const got = await fetcher(request.url);
  if (got.ok) await cache?.put(request.url, got.clone()).catch(() => {});
  return got;
}
