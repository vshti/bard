import { describe, expect, it, vi } from 'vitest';
import { handleStream, isProxiedRequest } from '../../src/sw/streamProxy';

// Node environment (vitest default): Request/Response/Blob/Headers come from Node 22.

const BASE = 'https://app.test/bard';

function fakeResponse(
  status: number,
  headers: Record<string, string> = {},
  body: BodyInit | null = null,
): Response {
  return new Response(body, { status, headers });
}

const unusedFetch: typeof fetch = async () => {
  throw new Error('unused');
};

describe('handleStream — /stream/', () => {
  it('forwards Range and the bearer token to Drive', async () => {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return fakeResponse(206, { 'Content-Range': 'bytes 0-1023/99999', 'Accept-Ranges': 'bytes' });
    });
    const req = new Request(`${BASE}/stream/file-1?ext=m4b&size=99999`, {
      headers: { Range: 'bytes=0-1023' },
    });

    const res = await handleStream(req, {
      getToken: async () => 't1',
      fetch: fetchFn,
      openLocal: async () => null,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://www.googleapis.com/drive/v3/files/file-1?alt=media');
    expect(calls[0].headers.Range).toBe('bytes=0-1023');
    expect(calls[0].headers.Authorization).toBe('Bearer t1');
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 0-1023/99999');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
  });

  it('retries with a forced refresh after a 401', async () => {
    const auths: string[] = [];
    const fetchFn = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      auths.push(((init?.headers ?? {}) as Record<string, string>).Authorization ?? '');
      if (auths.length === 1) return fakeResponse(401);
      return new Response('part-bytes', {
        status: 206,
        headers: { 'Content-Range': 'bytes 0-10/11', 'Accept-Ranges': 'bytes' },
      });
    });
    const getToken = vi.fn(async (force?: boolean) => (force ? 't2' : 't1'));
    const req = new Request(`${BASE}/stream/file-1?ext=mp3`, { headers: { Range: 'bytes=0-10' } });

    const res = await handleStream(req, {
      getToken,
      fetch: fetchFn,
      openLocal: async () => null,
    });

    expect(getToken.mock.calls).toEqual([[], [true]]);
    expect(auths).toEqual(['Bearer t1', 'Bearer t2']);
    expect(res.status).toBe(206);
    expect(await res.text()).toBe('part-bytes');
  });

  it('forces the content type from ext even when Drive says video/mp4', async () => {
    const fetchFn = vi.fn(async () => fakeResponse(200, { 'Content-Type': 'video/mp4' }));
    const res = await handleStream(new Request(`${BASE}/stream/file-1?ext=m4b`), {
      getToken: async () => 't',
      fetch: fetchFn,
      openLocal: async () => null,
    });
    expect(res.headers.get('Content-Type')).toBe('audio/mp4');
  });

  it('maps every audio extension from Addendum A10', async () => {
    const cases: Array<[string, string]> = [
      ['mp3', 'audio/mpeg'],
      ['m4b', 'audio/mp4'],
      ['m4a', 'audio/mp4'],
      ['aac', 'audio/aac'],
      ['ogg', 'audio/ogg'],
      ['opus', 'audio/ogg'],
      ['flac', 'audio/flac'],
    ];
    for (const [ext, type] of cases) {
      const fetchFn = vi.fn(async () => fakeResponse(200, { 'Content-Type': 'video/mp4' }));
      const res = await handleStream(new Request(`${BASE}/stream/f?ext=${ext}`), {
        getToken: async () => 't',
        fetch: fetchFn,
        openLocal: async () => null,
      });
      expect(res.headers.get('Content-Type')).toBe(type);
    }
  });

  it('synthesizes Content-Range from the size param when Drive omits it', async () => {
    const fetchFn = vi.fn(async () => fakeResponse(206));
    const req = new Request(`${BASE}/stream/file-1?ext=m4b&size=99999`, {
      headers: { Range: 'bytes=0-1023' },
    });

    const res = await handleStream(req, {
      getToken: async () => 't',
      fetch: fetchFn,
      openLocal: async () => null,
    });

    expect(res.headers.get('Content-Range')).toBe('bytes 0-1023/99999');
  });

  it('always sets Accept-Ranges: bytes', async () => {
    const fetchFn = vi.fn(async () => fakeResponse(200));
    const res = await handleStream(new Request(`${BASE}/stream/file-1?ext=mp3`), {
      getToken: async () => 't',
      fetch: fetchFn,
      openLocal: async () => null,
    });
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
  });
});

describe('a sound inside an EPUB', () => {
  const book = new Uint8Array(5000).map((_, i) => i % 251);
  const [at, size] = [1000, 800];
  const drive = (data = book) => {
    const asked: string[] = [];
    const fetchFn = vi.fn(async (_: RequestInfo | URL, init?: RequestInit) => {
      const range = (init!.headers as Record<string, string>).Range!;
      asked.push(range);
      const [, from, to] = /(\d+)-(\d+)/.exec(range)!.map(Number);
      return new Response(data.slice(from, to! + 1), { status: 206, headers: { 'Content-Range': `bytes ${from}-${to}/${data.length}`, 'Content-Type': 'application/epub+zip' } });
    }) as unknown as typeof fetch;
    return { asked, deps: { getToken: async () => 't', fetch: fetchFn, openLocal: async () => null } };
  };
  const get = (query: string, range: string | null, deps: Parameters<typeof handleStream>[1]) =>
    handleStream(new Request(`${BASE}/stream/book?ext=mp3&${query}`, range ? { headers: { Range: range } } : {}), deps);
  const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer());

  it.each([
    ['bytes=0-1', 0, 1], ['bytes=500-', 500, 799], ['bytes=-100', 700, 799], ['bytes=700-9000', 700, 799],
  ])('%s is a piece of the sound, never past its end', async (range, start, end) => {
    const { asked, deps } = drive();
    const res = await get(`at=${at}&size=${size}`, range, deps);
    expect(asked).toEqual([`bytes=${at + start}-${at + end}`]);
    expect(res.status).toBe(206);
    expect(Object.fromEntries(res.headers)).toEqual({ 'accept-ranges': 'bytes', 'content-type': 'audio/mpeg', 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${size}` });
    expect(await bytes(res)).toEqual(book.slice(at + start, at + end + 1));
  });

  it('without a range it is all of the sound; past the end 416', async () => {
    const { asked, deps } = drive();
    const res = await get(`at=${at}&size=${size}`, null, deps);
    expect([res.status, res.headers.get('Content-Range'), res.headers.get('Content-Length')]).toEqual([200, null, '800']);
    expect(asked).toEqual(['bytes=1000-1799']);
    const past = await get(`at=${at}&size=${size}`, 'bytes=800-', deps);
    expect([past.status, past.headers.get('Content-Range')]).toEqual([416, 'bytes */800']);
    expect(asked).toHaveLength(1);
  });

  it.each(['at=-1&size=5', 'at=1.5&size=5', 'at=0x10&size=5', 'at=1', 'at=1&size=0', 'at=1&size=5&packed=x', 'at=&size=5'])('%s is refused', async (query) => {
    const { asked, deps } = drive();
    expect((await get(query, null, deps)).status).toBe(400);
    expect(asked).toEqual([]);
  });

  it('a stale token is renewed once; the whole book instead of a piece is not passed on', async () => {
    const getToken = vi.fn(async (force?: boolean) => (force ? 't2' : 't1'));
    const answers = [fakeResponse(401), fakeResponse(206, {}, 'ab')];
    const res = await get('at=0&size=2', 'bytes=0-1', { getToken, fetch: async () => answers.shift()!, openLocal: async () => null });
    expect([res.status, getToken.mock.calls.length]).toEqual([206, 2]);
    expect((await get('at=0&size=2', 'bytes=0-1', { getToken, fetch: async () => fakeResponse(200, {}, 'the whole book'), openLocal: async () => null })).status).toBe(502);
  });

  it('packed: fetched once for all its pieces, and two are kept', async () => {
    const sound = new Uint8Array(20_000).map((_, i) => (i * i) % 7);
    const packed = new Uint8Array(await new Response(new Blob([sound]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer());
    const data = new Uint8Array(packed.length * 3);
    for (const i of [0, 1, 2]) data.set(packed, i * packed.length);
    const { asked, deps } = drive(data);
    const query = (i: number, length = sound.length): string => `at=${i * packed.length}&size=${length}&packed=${packed.length}`;
    const [one, two] = await Promise.all([get(query(0), 'bytes=0-9', deps), get(query(0), 'bytes=15000-', deps)]);
    expect(await bytes(one)).toEqual(sound.slice(0, 10));
    expect(await bytes(two)).toEqual(sound.slice(15_000));
    expect(two.headers.get('Content-Range')).toBe('bytes 15000-19999/20000');
    expect(asked).toHaveLength(1);
    await get(query(1), null, deps);
    await get(query(0), null, deps);
    expect(asked).toHaveLength(2);
    await get(query(2), null, deps);
    await get(query(0), null, deps);
    expect(asked).toHaveLength(3);
    await get(query(1), null, deps);
    expect(asked).toHaveLength(4);
    // Not as long as it says, and far too long.
    for (const wrong of [19_999, 20_001]) expect((await get(query(0, wrong), null, deps)).status).toBe(502);
    expect((await get(`at=0&size=100&packed=${65 * 1024 * 1024}`, null, deps)).status).toBe(413);
  });
});

describe('handleStream — /local/', () => {
  it('serves a ranged local file from OPFS', async () => {
    const blob = new Blob([new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])]);
    const openLocal = vi.fn(async () => blob);
    const req = new Request(`${BASE}/local/book-1/file-1?ext=m4b`, {
      headers: { Range: 'bytes=2-5' },
    });

    const res = await handleStream(req, {
      getToken: async () => 't',
      fetch: unusedFetch,
      openLocal,
    });

    expect(openLocal).toHaveBeenCalledWith('book-1', 'file-1');
    expect(res.status).toBe(206);
    expect(res.headers.get('Content-Range')).toBe('bytes 2-5/10');
    expect(res.headers.get('Accept-Ranges')).toBe('bytes');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([2, 3, 4, 5]));
  });

  it('serves the whole local file when no Range is sent', async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    const res = await handleStream(new Request(`${BASE}/local/b1/f1?ext=mp3`), {
      getToken: async () => 't',
      fetch: unusedFetch,
      openLocal: async () => blob,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Length')).toBe('3');
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('416s an unsatisfiable local range', async () => {
    const blob = new Blob([new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])]);
    const req = new Request(`${BASE}/local/book-1/file-1?ext=m4b`, {
      headers: { Range: 'bytes=99-100' },
    });
    const res = await handleStream(req, {
      getToken: async () => 't',
      fetch: unusedFetch,
      openLocal: async () => blob,
    });
    expect(res.status).toBe(416);
    expect(res.headers.get('Content-Range')).toBe('bytes */10');
  });

  it('404s a missing local file', async () => {
    const res = await handleStream(new Request(`${BASE}/local/book-1/gone?ext=m4b`), {
      getToken: async () => 't',
      fetch: unusedFetch,
      openLocal: async () => null,
    });
    expect(res.status).toBe(404);
  });
});

describe('handleStream — other paths', () => {
  it('404s paths that are neither stream nor local', async () => {
    const res = await handleStream(new Request(`${BASE}/assets/app.js`), {
      getToken: async () => 't',
      fetch: unusedFetch,
      openLocal: async () => null,
    });
    expect(res.status).toBe(404);
  });
});
describe('handleStream with a browser-like fetch', () => {
  it('does not call fetch with the deps object as `this` (worker "Illegal invocation")', async () => {
    function strictFetch(this: unknown): Promise<Response> {
      if (this !== undefined && this !== globalThis) {
        return Promise.reject(new TypeError("Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation"));
      }
      return Promise.resolve(fakeResponse(206, { 'Content-Range': 'bytes 0-9/100' }));
    }
    const req = new Request(`${BASE}/stream/file-1?ext=m4b&size=100`, { headers: { Range: 'bytes=0-9' } });
    const res = await handleStream(req, {
      getToken: async () => 't1',
      fetch: strictFetch as unknown as typeof fetch,
      openLocal: async () => null,
    });
    expect(res.status).toBe(206);
  });
});

describe('isProxiedRequest (plan 1.2 Task 14, m11)', () => {
  const origin = 'https://owner.github.io';
  const base = '/bard/';
  it.each([
    ['https://owner.github.io/bard/stream/f1?ext=mp3', true],
    ['https://owner.github.io/bard/local/b1/f1?ext=mp3', true],
    ['https://elsewhere.example/bard/stream/f1', false],
    ['https://owner.github.io/other-app/stream/f1', false],
    ['https://owner.github.io/bard/assets/stream/x.js', false],
    ['https://owner.github.io/bard/index.html', false],
  ])('sw ignores /stream/ on another origin or outside base: %s → %s', (url, expected) => {
    expect(isProxiedRequest(new URL(url), origin, base)).toBe(expected);
  });
});
