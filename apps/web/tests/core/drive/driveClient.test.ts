import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  AuthExpiredError,
  DriveApiError,
  DriveClient,
  RateLimitError,
  SyncTokenGoneError,
  type TokenProvider,
} from '../../../src/core/drive/driveClient';
import { FakeDrive } from '../../../src/dev/fakeDrive';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

interface FetchCall {
  url: string;
  init?: RequestInit;
}

function makeFetch(responder: (url: string, init: RequestInit | undefined, call: number) => Response) {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    return responder(url, init, calls.length - 1);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const rawFile = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 'f1',
  name: 'a.m4b',
  mimeType: 'video/mp4',
  size: '123',
  md5Checksum: 'abc',
  modifiedTime: '2026-01-01T00:00:00Z',
  parents: ['root'],
  ...over,
});

const noTokens: TokenProvider = { getToken: async () => 'tok' };

test('listChildren follows nextPageToken across pages and sends the spec q', async () => {
  const { fetchImpl, calls } = makeFetch((_url, _init, i) =>
    i === 0
      ? json({
          files: [rawFile({ id: 'a', name: 'a.m4b', parents: ['root'] })],
          nextPageToken: 'p2',
        })
      : json({
          files: [
            rawFile({ id: 'b', name: 'B', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] }),
          ],
        }),
  );
  const drive = new DriveClient(noTokens, fetchImpl);
  const nodes = await drive.listChildren('root');
  expect(nodes.map((n) => n.id)).toEqual(['a', 'b']);
  expect(nodes[0]).toMatchObject({
    id: 'a',
    name: 'a.m4b',
    isFolder: false,
    size: '123',
    md5: 'abc',
    modifiedTime: '2026-01-01T00:00:00Z',
    parentId: 'root',
  });
  expect(nodes[1].isFolder).toBe(true);
  expect(calls).toHaveLength(2);
  const first = new URL(calls[0].url);
  expect(first.searchParams.get('q')).toBe("'root' in parents and trashed=false");
  // A3: every file request includes trashed in fields.
  expect(first.searchParams.get('fields')).toContain('trashed');
  expect(new URL(calls[1].url).searchParams.get('pageToken')).toBe('p2');
});

test('listSharedFolders asks for folders that others share, all pages', async () => {
  const { fetchImpl, calls } = makeFetch((_url, _init, i) =>
    json({
      files: [rawFile({ id: `s${i}`, name: 'Shared', mimeType: 'application/vnd.google-apps.folder', parents: undefined })],
      ...(i === 0 ? { nextPageToken: 'p2' } : {}),
    }),
  );
  const nodes = await new DriveClient(noTokens, fetchImpl).listSharedFolders();
  expect(nodes.map((n) => [n.id, n.isFolder, n.parentId])).toEqual([['s0', true, null], ['s1', true, null]]);
  expect(new URL(calls[0].url).searchParams.get('q')).toBe(
    "sharedWithMe=true and mimeType='application/vnd.google-apps.folder' and trashed=false",
  );
  expect(new URL(calls[1].url).searchParams.get('pageToken')).toBe('p2');
});

test('the fake Drive answers it', async () => {
  const fake = new FakeDrive();
  Object.assign(fake.addFolder('nowhere', 'From a friend', 'shared'), { parents: [], sharedWithMe: true });
  Object.assign(fake.addFile('nowhere', { name: 'a.txt' }), { parents: [], sharedWithMe: true });
  Object.assign(fake.addFolder('nowhere', 'Thrown away'), { parents: [], sharedWithMe: true, trashed: true });
  const nodes = await new DriveClient(noTokens, fake.fetch).listSharedFolders();
  expect(nodes.map((n) => n.name)).toEqual(['From a friend']);
});

test('readRange sends bytes=offset-(offset+length-1) and keeps the token out of the URL', async () => {
  const { fetchImpl, calls } = makeFetch(() => new Response(new Uint8Array([9, 8, 7]), { status: 206 }));
  const drive = new DriveClient({ getToken: async () => 'sekret' }, fetchImpl);
  const bytes = await drive.readRange('f1', 100, 50);
  expect(bytes).toEqual(new Uint8Array([9, 8, 7]));
  expect(new Headers(calls[0].init?.headers).get('Range')).toBe('bytes=100-149');
  expect(new Headers(calls[0].init?.headers).get('Authorization')).toBe('Bearer sekret');
  expect(calls[0].url).toContain('alt=media');
  expect(calls[0].url).not.toContain('sekret');
});

test('readText returns the body as text', async () => {
  const { fetchImpl } = makeFetch(() => new Response('hello'));
  const drive = new DriveClient(noTokens, fetchImpl);
  expect(await drive.readText('f1')).toBe('hello');
});

test('401 refreshes once and retries; a second 401 throws AuthExpiredError', async () => {
  let forced = 0;
  let n = 0;
  const { fetchImpl } = makeFetch(() => {
    n++;
    return n === 1 ? new Response(null, { status: 401 }) : json({ files: [] });
  });
  const tokens: TokenProvider = {
    getToken: vi.fn(async (forceRefresh?: boolean) => {
      if (forceRefresh) forced++;
      return 'tok';
    }),
  };
  const drive = new DriveClient(tokens, fetchImpl);
  await drive.listChildren('root');
  expect(forced).toBe(1);
  expect(n).toBe(2);

  const { fetchImpl: always401 } = makeFetch(() => new Response(null, { status: 401 }));
  const drive2 = new DriveClient(noTokens, always401);
  await expect(drive2.listChildren('root')).rejects.toThrow(AuthExpiredError);
});

test('403 userRateLimitExceeded then 429 back off, then succeed', async () => {
  const slept: number[] = [];
  let n = 0;
  const { fetchImpl } = makeFetch(() => {
    n++;
    if (n === 1) return json({ error: { reason: 'userRateLimitExceeded' } }, 403);
    if (n === 2) return new Response(null, { status: 429 });
    return json({ files: [] });
  });
  const drive = new DriveClient(
    noTokens,
    fetchImpl,
    async (ms) => {
      slept.push(ms);
    },
  );
  await drive.listChildren('root');
  expect(n).toBe(3);
  expect(slept).toHaveLength(2);
  // base 1000 * 2^n plus 0-250 ms jitter.
  expect(slept[0]).toBeGreaterThanOrEqual(1000);
  expect(slept[0]).toBeLessThanOrEqual(1250);
  expect(slept[1]).toBeGreaterThanOrEqual(2000);
  expect(slept[1]).toBeLessThanOrEqual(2250);
});

test('gives up with RateLimitError after 6 attempts', async () => {
  const slept: number[] = [];
  let n = 0;
  const { fetchImpl } = makeFetch(() => {
    n++;
    return new Response(null, { status: 429 });
  });
  const drive = new DriveClient(
    noTokens,
    fetchImpl,
    async (ms) => {
      slept.push(ms);
    },
  );
  await expect(drive.listChildren('root')).rejects.toThrow(RateLimitError);
  expect(n).toBe(6);
  expect(slept).toHaveLength(5);
});

test('403 rate limits nest the reason in error.errors[0] or status RESOURCE_EXHAUSTED', async () => {
  // Drive v3 puts the reason under error.errors[0].reason (finding #23); a
  // top-level-only check misses it and the 403 becomes a dropped queue entry.
  const bodies = [
    { error: { code: 403, message: 'Rate Limited', errors: [{ reason: 'userRateLimitExceeded' }] } },
    { error: { code: 403, message: 'Rate Limited', errors: [{ reason: 'rateLimitExceeded' }] } },
    { error: { code: 403, message: 'Quota exceeded', status: 'RESOURCE_EXHAUSTED', errors: [] } },
  ];
  for (const body of bodies) {
    let n = 0;
    const slept: number[] = [];
    const { fetchImpl } = makeFetch(() => {
      n++;
      return n === 1 ? json(body, 403) : json({ files: [] });
    });
    const drive = new DriveClient(
      noTokens,
      fetchImpl,
      async (ms) => {
        slept.push(ms);
      },
    );
    await drive.listChildren('root');
    expect(n).toBe(2);
    expect(slept).toHaveLength(1);
  }
});

test('403 that is not a rate limit is fatal without retrying', async () => {
  let n = 0;
  const slept: number[] = [];
  const { fetchImpl } = makeFetch(() => {
    n++;
    return json({ error: { code: 403, message: 'Not the owner', errors: [{ reason: 'forbidden' }] } }, 403);
  });
  const drive = new DriveClient(
    noTokens,
    fetchImpl,
    async (ms) => {
      slept.push(ms);
    },
  );
  await expect(drive.listChildren('root')).rejects.toThrow(DriveApiError);
  expect(n).toBe(1);
  expect(slept).toHaveLength(0);
});

test('appDataPut creates with POST multipart when absent, PATCHes when present', async () => {
  const { fetchImpl, calls } = makeFetch((url, init) => {
    const method = init?.method ?? 'GET';
    if (method === 'POST') return json({ id: 'ov1', modifiedTime: 'm1' });
    if (method === 'PATCH') return json({ id: 'ov1', modifiedTime: 'm2' });
    return json({ files: [] }); // appDataFolder listing finds nothing yet
  });
  const drive = new DriveClient(noTokens, fetchImpl);
  const created = await drive.appDataPut('overrides.json', '{"schemaVersion":1}');
  expect(created.version).toBe('m1');
  const post = calls.find((c) => c.init?.method === 'POST');
  expect(post).toBeDefined();
  expect(post!.url).toContain('upload/drive/v3/files');
  expect(new URL(post!.url).searchParams.get('uploadType')).toBe('multipart');
  expect(new Headers(post!.init?.headers).get('Content-Type')).toContain('multipart/related; boundary=');
  const body = String(post!.init?.body);
  expect(body).toContain('"name":"overrides.json"');
  expect(body).toContain('"parents":["appDataFolder"]');
  expect(body).toContain('{"schemaVersion":1}');
  // Content stays out of the URL (global constraint).
  for (const c of calls) expect(c.url).not.toContain('schemaVersion');

  // Second put reuses the name map (A3) and PATCHes.
  const updated = await drive.appDataPut('overrides.json', '{"schemaVersion":1,"split":[]}');
  expect(updated.version).toBe('m2');
  const patch = calls.filter((c) => c.init?.method === 'PATCH').at(-1);
  expect(patch).toBeDefined();
  expect(patch!.url).toContain('upload/drive/v3/files/ov1');
  const patchUrl = new URL(patch!.url);
  expect(patchUrl.searchParams.get('uploadType')).toBe('media');
  expect(patchUrl.searchParams.get('fields')).toBe('id,modifiedTime');
});

test('appDataGet returns text and version, or null when absent', async () => {
  let exists = false;
  const { fetchImpl } = makeFetch((url) => {
    if (url.includes('alt=media')) return new Response('{"a":1}');
    if (url.includes('spaces=appDataFolder')) {
      return json({
        files: exists ? [{ id: 'st1', name: 'state.json', modifiedTime: 'm9' }] : [],
      });
    }
    return exists ? json(rawFile({ id: 'st1', name: 'state.json', modifiedTime: 'm9' })) : new Response(null, { status: 404 });
  });
  const drive = new DriveClient(noTokens, fetchImpl);
  expect(await drive.appDataGet('state.json')).toBeNull();
  exists = true;
  expect(await drive.appDataGet('state.json')).toEqual({ text: '{"a":1}', version: 'm9' });
});

test('appDataList lists the whole app folder and filters by prefix', async () => {
  const { fetchImpl, calls } = makeFetch((_url, _init, i) =>
    i === 0
      ? json({
          files: [
            { id: 'p1', name: 'progress/b1.json', modifiedTime: 'm1' },
            { id: 'p2', name: 'progress/b2.json', modifiedTime: 'm2' },
            { id: 's1', name: 'settings.json', modifiedTime: 'm3' },
          ],
          nextPageToken: 'p2tok',
        })
      : json({ files: [{ id: 'o1', name: 'overrides.json', modifiedTime: 'm4' }] }),
  );
  const drive = new DriveClient(noTokens, fetchImpl);
  const list = await drive.appDataList('progress/');
  expect(list.map((e) => e.name)).toEqual(['progress/b1.json', 'progress/b2.json']);
  expect(list[0].version).toBe('m1');
  expect(calls).toHaveLength(2);
  const params = new URL(calls[0].url).searchParams;
  expect(params.get('spaces')).toBe('appDataFolder');
  expect(params.get('pageSize')).toBe('1000');
  expect(params.get('fields')).toBe('nextPageToken,files(id,name,modifiedTime)');
});

test('appDataDelete removes a known app file and skips unknown names', async () => {
  const { fetchImpl, calls } = makeFetch((url, init) => {
    if (init?.method === 'DELETE') return new Response(null, { status: 204 });
    if (url.includes('spaces=appDataFolder')) {
      return json({ files: [{ id: 'st1', name: 'state.json', modifiedTime: 'm1' }] });
    }
    return json({});
  });
  const drive = new DriveClient(noTokens, fetchImpl);
  await drive.appDataDelete('state.json');
  const deletes = calls.filter((c) => c.init?.method === 'DELETE');
  expect(deletes).toHaveLength(1);
  expect(deletes[0].url).toContain('drive/v3/files/st1');
  // Unknown name: resolution lists the folder, finds nothing, no DELETE is sent.
  await drive.appDataDelete('nope.json');
  expect(calls.filter((c) => c.init?.method === 'DELETE')).toHaveLength(1);
});

test('getStartPageToken returns the token', async () => {
  const { fetchImpl, calls } = makeFetch(() => json({ kind: 'drive#startPageToken', startPageToken: 'stp1' }));
  const drive = new DriveClient(noTokens, fetchImpl);
  expect(await drive.getStartPageToken()).toBe('stp1');
  expect(calls[0].url).toContain('changes/startPageToken');
});

test('listChanges merges pages until newStartPageToken and maps removals', async () => {
  const { fetchImpl, calls } = makeFetch((_url, _init, i) =>
    i === 0
      ? json({
          changes: [{ fileId: 'a', removed: false, file: rawFile({ id: 'a', name: 'a.m4b', parents: ['root'] }) }],
          nextPageToken: 'p2',
        })
      : json({
          changes: [{ fileId: 'b', removed: true }, { fileId: 'c', file: rawFile({ id: 'c', trashed: true }) }],
          newStartPageToken: 'nxt',
        }),
  );
  const drive = new DriveClient(noTokens, fetchImpl);
  const result = await drive.listChanges('tok0');
  expect(result.newStartPageToken).toBe('nxt');
  expect(result.changes).toHaveLength(3);
  expect(result.changes[0]).toEqual({ fileId: 'a', removed: false, file: expect.objectContaining({ id: 'a' }) });
  expect(result.changes[1]).toEqual({ fileId: 'b', removed: true });
  // A4: the scanner treats file.trashed === true as a removal; the client maps it faithfully.
  expect(result.changes[2]).toEqual({
    fileId: 'c',
    removed: false,
    file: expect.objectContaining({ id: 'c', trashed: true }),
  });
  // Drive v3 requires `pageToken` on every changes.list call; there is no
  // `syncToken` (plan 1.1 Task 1, finding #3 — the assertion here used to be
  // `syncToken === 'tok0'`, which asserted the wrong contract).
  expect(new URL(calls[0].url).searchParams.get('pageToken')).toBe('tok0');
  expect(new URL(calls[0].url).searchParams.has('syncToken')).toBe(false);
  expect(new URL(calls[1].url).searchParams.get('pageToken')).toBe('p2');
});

test('listChanges throws SyncTokenGoneError on 410', async () => {
  const { fetchImpl } = makeFetch(() => new Response(null, { status: 410 }));
  const drive = new DriveClient(noTokens, fetchImpl);
  await expect(drive.listChanges('stale')).rejects.toThrow(SyncTokenGoneError);
});

test('listChanges maps a 400/404 mentioning the page token to SyncTokenGoneError', async () => {
  // Real Drive rejects a missing or stale pageToken with 400/404, not 410
  // (finding #3); the scanner self-heals with a full scan on SyncTokenGoneError.
  const missing = makeFetch(() =>
    json({ error: { code: 400, message: 'Required parameter: pageToken' } }, 400),
  );
  const driveA = new DriveClient(noTokens, missing.fetchImpl);
  await expect(driveA.listChanges('x')).rejects.toThrow(SyncTokenGoneError);

  const invalid = makeFetch(() => json({ error: { code: 404, message: 'Invalid page token: x' } }, 404));
  const driveB = new DriveClient(noTokens, invalid.fetchImpl);
  await expect(driveB.listChanges('x')).rejects.toThrow(SyncTokenGoneError);

  // A 404 that does not mention the page token stays a plain DriveApiError.
  const other = makeFetch(() => json({ error: { code: 404, message: 'File not found' } }, 404));
  const driveC = new DriveClient(noTokens, other.fetchImpl);
  await expect(driveC.listChanges('x')).rejects.toThrow(DriveApiError);
});
test('requests do not call fetch with a foreign `this` (browser "Illegal invocation")', async () => {
  function strictFetch(this: unknown): Promise<Response> {
    if (this !== undefined && this !== globalThis) {
      return Promise.reject(new TypeError("Failed to execute 'fetch' on 'Window': Illegal invocation"));
    }
    return Promise.resolve(json({ files: [] }));
  }
  const drive = new DriveClient(noTokens, strictFetch as unknown as typeof fetch);
  await expect(drive.listChildren('root')).resolves.toEqual([]);
});

// ---- plan 1.2 Task 7 ----------------------------------------------------------

test('app-file 404 re-lists and the queued write is kept', async () => {
  // The cached id was deleted elsewhere: PATCH 404 → relist (gone) → create.
  const { fetchImpl, calls } = makeFetch((url, init) => {
    if (url.includes('spaces=appDataFolder')) {
      return calls.filter((c) => c.url.includes('spaces=appDataFolder')).length === 1
        ? json({ files: [{ id: 'old', name: 'progress/b.json', modifiedTime: 't1' }] })
        : json({ files: [] });
    }
    if (init?.method === 'PATCH') return new Response('{}', { status: 404 });
    if (init?.method === 'POST') return json({ id: 'new', modifiedTime: 't2' });
    return json({});
  });
  const drive = new DriveClient(noTokens, fetchImpl);
  await drive.appDataList('');
  await expect(drive.appDataPut('progress/b.json', '{}')).resolves.toEqual({ version: 't2' });
  expect(calls.some((c) => c.init?.method === 'POST')).toBe(true);
});

test('appDataGet retries when the file changes between reads', async () => {
  let contentReads = 0;
  let metaReads = 0;
  const { fetchImpl } = makeFetch((url) => {
    if (url.includes('spaces=appDataFolder')) return json({ files: [{ id: 'p', name: 'progress/b.json', modifiedTime: 't1' }] });
    if (url.includes('alt=media')) {
      contentReads++;
      return new Response(contentReads === 1 ? 'old' : 'new', { status: 200 });
    }
    metaReads++;
    return json(rawFile({ id: 'p', modifiedTime: 't2' })); // changed after the listing
  });
  const drive = new DriveClient(noTokens, fetchImpl);
  const got = await drive.appDataGet('progress/b.json');
  expect(got).toEqual({ text: 'new', version: 't2' });
  expect(contentReads).toBe(2);
});

test('readRange rejects a 200 full body', async () => {
  const { fetchImpl } = makeFetch(() => new Response(new Uint8Array(1000), { status: 200 }));
  const drive = new DriveClient(noTokens, fetchImpl);
  await expect(drive.readRange('f', 0, 100)).rejects.toThrow(/range/i);
  const ok = makeFetch(() => new Response(new Uint8Array(100), { status: 206 }));
  await expect(new DriveClient(noTokens, ok.fetchImpl).readRange('f', 0, 100)).resolves.toHaveLength(100);
  const long = makeFetch(() => new Response(new Uint8Array(150), { status: 206 }));
  await expect(new DriveClient(noTokens, long.fetchImpl).readRange('f', 0, 100)).rejects.toThrow(/range/i);
});

test('503 is retried', async () => {
  const slept: number[] = [];
  let n = 0;
  const { fetchImpl } = makeFetch(() => {
    n++;
    return n < 3 ? new Response(null, { status: 503 }) : json({ files: [] });
  });
  const drive = new DriveClient(noTokens, fetchImpl, async (ms) => {
    slept.push(ms);
  });
  await expect(drive.listChildren('root')).resolves.toEqual([]);
  expect(n).toBe(3);
  expect(slept).toHaveLength(2);
});

test('a shortcut to a folder lists as that folder', async () => {
  const { fetchImpl, calls } = makeFetch(() =>
    json({
      files: [
        rawFile({
          id: 'sc1',
          name: 'Series link',
          mimeType: 'application/vnd.google-apps.shortcut',
          size: undefined,
          shortcutDetails: { targetId: 'real', targetMimeType: 'application/vnd.google-apps.folder' },
        }),
      ],
    }),
  );
  const drive = new DriveClient(noTokens, fetchImpl);
  const [node] = await drive.listChildren('root');
  expect(node).toMatchObject({ id: 'real', isFolder: true, shortcutId: 'sc1', name: 'Series link' });
  expect(decodeURIComponent(calls[0]!.url)).toContain('shortcutDetails(targetId,targetMimeType)');
});

test('a file that is created has a version, as Drive sends modifiedTime only when asked', async () => {
  const fake = new FakeDrive();
  const drive = new DriveClient(noTokens, fake.fetch);
  const { version } = await drive.appDataPut('progress/b.json', '{}');
  expect(version).toBe(fake.appData('progress/b.json')!.version);
  expect(await drive.appDataGet('progress/b.json')).toEqual({ text: '{}', version });
  expect((await drive.appDataPut('progress/b.json', '{"a":1}')).version).toBe(fake.appData('progress/b.json')!.version);
});

// ---- plan 3.1, final review I2: Drive allows two files of one name --------------

type Listed = { id: string; name: string; modifiedTime?: string };
const NAME = 'progress/b.json';
const file = (id: string, modifiedTime?: string): Listed => ({ id, name: NAME, ...(modifiedTime ? { modifiedTime } : {}) });
const OLD = file('a-old', '2026-12-24T10:00:00Z');
const NEW = file('b-new', '2026-12-24T10:00:00.500Z');

/** An app folder that lists these pages; each file's text is its id. */
function folder(pages: Listed[][]) {
  const all = () => pages.flat();
  const { fetchImpl, calls } = makeFetch((url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (searchParams.get('spaces')) {
      const at = Number(searchParams.get('pageToken') ?? 0);
      return json({ files: pages[at] ?? [], ...(at + 1 < pages.length ? { nextPageToken: String(at + 1) } : {}) });
    }
    const id = pathname.split('/').pop()!;
    const found = all().find((f) => f.id === id);
    if (!found) return json({}, 404);
    if (init?.method === 'DELETE') {
      pages = pages.map((page) => page.filter((f) => f.id !== id));
      return new Response(null, { status: 204 });
    }
    return searchParams.get('alt') === 'media' ? new Response(id) : json(found);
  });
  const deleted = () => calls.filter((c) => c.init?.method === 'DELETE').map((c) => c.url.split('/').pop());
  return { client: new DriveClient(noTokens, fetchImpl), calls, deleted, ids: () => all().map((f) => f.id) };
}

test.each<[string, Listed[][], string]>([
  ['the newest last', [[OLD, NEW]], 'b-new'],
  ['the newest first', [[NEW, OLD]], 'b-new'],
  ['the newest on the first of several pages', [[NEW], [file('x', '2026-12-01T00:00:00Z')], [OLD]], 'b-new'],
  ['the newest on the last page', [[OLD], [], [NEW]], 'b-new'],
  ['equal times: the same one in any order', [[file('a', OLD.modifiedTime), file('b', OLD.modifiedTime)]], 'b'],
  ['equal times, the other way round', [[file('b', OLD.modifiedTime), file('a', OLD.modifiedTime)]], 'b'],
  ['one without a time counts as the oldest', [[OLD, file('z')]], 'a-old'],
  ['one without a time, listed first', [[file('z'), OLD]], 'a-old'],
])('of two files of one name the newest counts: %s', async (_what, pages, id) => {
  const { client } = folder(pages);
  const list = await client.appDataList('progress/');
  expect(list).toEqual([{ name: NAME, version: pages.flat().find((f) => f.id === id)!.modifiedTime }]);
  expect((await client.appDataGet(NAME))!.text).toBe(id);
});

test.each([[[[OLD, NEW]]], [[[NEW], [OLD]]]])('deleting a name deletes every file of it, the newest last: what is left after a failure is that one', async (pages) => {
  const { client, deleted, ids } = folder([...pages, [{ id: 'other', name: 'progress/c.json', modifiedTime: OLD.modifiedTime }]]);
  await client.appDataGet(NAME); // one of the two is known already
  await client.appDataDelete(NAME);
  expect(deleted()).toEqual(['a-old', 'b-new']);
  expect(ids()).toEqual(['other']);
  expect(await client.appDataGet(NAME)).toBeNull();
});

test('deleting one version leaves the other files of that name', async () => {
  const { client, deleted } = folder([[OLD, NEW]]);
  await client.appDataDelete(NAME, OLD.modifiedTime);
  expect(deleted()).toEqual(['a-old']);
  await client.appDataDelete(NAME, OLD.modifiedTime); // written over or gone by now
  expect(deleted()).toEqual(['a-old']);
  expect((await client.appDataGet(NAME))!.text).toBe('b-new');
});

test('a file that somebody else deletes just then is no failure', async () => {
  const { client } = folder([[OLD]]);
  await client.appDataList('');
  const [one, two] = [client.appDataDelete(NAME), client.appDataDelete(NAME)];
  await expect(Promise.all([one, two])).resolves.toEqual([undefined, undefined]);
});

describe('a file that the listing does not show yet (re-review N3)', () => {
  /** Its id is known, as when it was just written; then the folder is listed as `pages`. */
  async function unlisted(entry: Listed, pages: Listed[][], gone = false) {
    let written = false;
    const { fetchImpl, calls } = makeFetch((url, init) => {
      const { searchParams, pathname } = new URL(url);
      if (init?.method === 'POST') return json({ id: entry.id, modifiedTime: entry.modifiedTime });
      if (searchParams.get('spaces')) return json({ files: written ? pages.flat() : [] });
      if (init?.method === 'DELETE') return new Response(null, { status: gone && pathname.endsWith(`/${entry.id}`) ? 404 : 204 });
      return json({}, 404);
    });
    const client = new DriveClient(noTokens, fetchImpl);
    await client.appDataPut(NAME, '{}');
    written = true;
    const deleted = () => calls.filter((c) => c.init?.method === 'DELETE').map((c) => c.url.split('/').pop());
    return { client, deleted };
  }

  test('forgotten seconds after its first save, it is deleted by the id known here', async () => {
    const { client, deleted } = await unlisted(NEW, [[]]);
    await client.appDataDelete(NAME);
    expect(deleted()).toEqual(['b-new']);
    expect(await client.appDataGet(NAME)).toBeNull();
  });

  test('with an older one that is listed: both, the newest last', async () => {
    const { client, deleted } = await unlisted(NEW, [[OLD]]);
    await client.appDataDelete(NAME);
    expect(deleted()).toEqual(['a-old', 'b-new']);
  });

  test('gone already: that is deleted too, and its id is known no longer', async () => {
    const { client, deleted } = await unlisted(NEW, [[]], true);
    await client.appDataDelete(NAME);
    await client.appDataDelete(NAME);
    expect(deleted()).toEqual(['b-new']);
  });

  test('listed as well: deleted once', async () => {
    const { client, deleted } = await unlisted(NEW, [[NEW]]);
    await client.appDataDelete(NAME);
    expect(deleted()).toEqual(['b-new']);
  });

  test('with a version only what is listed with it goes', async () => {
    const { client, deleted } = await unlisted(NEW, [[OLD]]);
    await client.appDataDelete(NAME, NEW.modifiedTime);
    expect(deleted()).toEqual([]);
    await client.appDataDelete(NAME, OLD.modifiedTime);
    expect(deleted()).toEqual(['a-old']);
  });
});

describe('a request that never settles', () => {
  const never = new Promise<never>(() => {});
  /** The head comes, the body doesn't. */
  const halfAnswer = (): Response => new Response(new ReadableStream({ start: () => {} }), { status: 200 });
  const outcome = (p: Promise<unknown>) => {
    const now: { is: unknown } = { is: 'waits' };
    p.then(() => (now.is = 'done'), (e: unknown) => (now.is = e));
    return now;
  };
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  test.each([
    ['metadata', (d: DriveClient) => d.getFile('f')],
    ['a folder', (d: DriveClient) => d.listChildren('f')],
    ['the changes', (d: DriveClient) => d.listChanges('t')],
    ['a small text', (d: DriveClient) => d.readText('f')],
    ['a file of Bard', (d: DriveClient) => d.appDataGet('settings.json')],
  ])('%s: given up after a minute, as without a connection', async (_, ask) => {
    for (const answer of [() => never, async () => halfAnswer()]) {
      const signals: Array<AbortSignal | null | undefined> = [];
      const drive = new DriveClient(noTokens, ((_url: string, init?: RequestInit) => (signals.push(init?.signal), answer())) as unknown as typeof fetch);
      const got = outcome(ask(drive));
      await vi.advanceTimersByTimeAsync(59_000);
      expect(got.is).toBe('waits');
      await vi.advanceTimersByTimeAsync(2_000);
      expect(got.is).toBeInstanceOf(TypeError);
      expect(signals.map((s) => s?.aborted)).toEqual([true]);
      expect(vi.getTimerCount()).toBe(0);
    }
  });

  test('a write and a part of a book may take longer', async () => {
    const app = { id: 'a', name: 'x.json', modifiedTime: 't' };
    const fetchImpl = (async (url: string, init?: RequestInit) =>
      init?.method === 'PATCH' || url.includes('alt=media') ? never : json({ files: [app] })) as unknown as typeof fetch;
    const drive = new DriveClient(noTokens, fetchImpl);
    const both = [outcome(drive.appDataPut('x.json', '{}')), outcome(drive.readRange('f', 0, 10))];
    await vi.advanceTimersByTimeAsync(600_000);
    expect(both.map((b) => b.is)).toEqual(['waits', 'waits']);
  });

  test('each try has its own minute', async () => {
    let tries = 0;
    const slow = (async () => {
      await new Promise((r) => setTimeout(r, 40_000));
      return tries++ === 0 ? json({}, 503) : json(rawFile());
    }) as unknown as typeof fetch;
    const got = new DriveClient(noTokens, slow).getFile('f1');
    await vi.advanceTimersByTimeAsync(90_000);
    expect((await got).id).toBe('f1');
  });
});
