import { describe, expect, it, vi } from 'vitest';
import { handleFont, isFont } from '../../src/sw/fonts';

const URL_ = 'https://bard.test/bard/fonts/literata-400.woff2';
const cacheOf = (kept: Map<string, Response>) =>
  ({ open: async () => ({ match: async (u: string) => kept.get(u)?.clone(), put: async (u: string, r: Response) => void kept.set(u, r) }) }) as unknown as CacheStorage;
const request = { url: URL_ } as Request;

describe('the fonts of the reader', () => {
  it('knows them by their address', () => {
    const is = (u: string) => isFont(new URL(u), 'https://bard.test', '/bard/');
    expect(is(URL_)).toBe(true);
    expect(is('https://bard.test/bard/fonts/literata-LICENSE.txt')).toBe(false);
    expect(is('https://other.test/bard/fonts/a.woff2')).toBe(false);
    expect(is('https://bard.test/bard/stream/fonts/a.woff2')).toBe(false);
  });

  it('asks for one once, and keeps no failure', async () => {
    const kept = new Map<string, Response>();
    const fetcher = vi.fn(async () => new Response('no', { status: 503 }));
    expect((await handleFont(request, cacheOf(kept), fetcher)).status).toBe(503);
    expect(kept.size).toBe(0);
    fetcher.mockImplementation(async () => new Response('font'));
    expect(await (await handleFont(request, cacheOf(kept), fetcher)).text()).toBe('font');
    expect(await (await handleFont(request, cacheOf(kept), fetcher)).text()).toBe('font');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('shows one without a cache too', async () => {
    const none = { open: async () => Promise.reject(new Error('no room')) } as unknown as CacheStorage;
    expect(await (await handleFont(request, none, async () => new Response('font'))).text()).toBe('font');
  });
});
