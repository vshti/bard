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
