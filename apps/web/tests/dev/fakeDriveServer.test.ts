/**
 * Plan 3.1 Task 7: FakeDrive over HTTP, for the demo app in the emulator.
 * The servers here take a free port: 5190 may be in use.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, resolveConfig } from 'vite';
import { demoDrive, fakeDriveHandler } from '../../build/fakeDriveServer';
import { DriveClient } from '../../src/core/drive/driveClient';
import { FAKE_DRIVE_URL, toFakeDrive } from '../../src/dev/androidDemo';

const AUDIO = '/drive/v3/files/demo-lantern-m4b?alt=media';
const APP = 'https://localhost';

let server: Server;
let base: string;
const logged: string[] = [];

async function listen(s: Server): Promise<string> {
  await new Promise<void>((done) => s.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  server = createHttpServer(fakeDriveHandler(await demoDrive(), (line) => logged.push(line)));
  base = await listen(server);
});

afterAll(() => {
  server.closeAllConnections();
  server.close();
});

const SIGNED_IN = { Authorization: 'Bearer demo-token' };
const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers: { ...SIGNED_IN, ...headers } });

const test = (route: string, body: unknown, type = 'application/json') =>
  fetch(`${base}/__test/${route}`, {
    method: 'POST',
    headers: { 'Content-Type': type },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

beforeEach(async () => {
  await test('offline', { offline: false });
  await test('latency', { ms: 0 });
  await test('speed', { bytesPerSecond: 0 });
});

describe('Drive over HTTP', () => {
  it('answers a range of the demo audio', async () => {
    const file = await readFile(join(process.cwd(), 'demo', 'audio', 'chapters.m4b'));
    const res = await get(AUDIO, { Range: 'bytes=100-199' });
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe(`bytes 100-199/${file.length}`);
    expect(res.headers.get('content-length')).toBe('100');
    expect(res.headers.get('content-type')).toBe('audio/mp4');
    expect(Buffer.from(await res.arrayBuffer()).equals(file.subarray(100, 200))).toBe(true);
    const past = await get(AUDIO, { Range: `bytes=${file.length}-` });
    expect(past.status).toBe(416);
    expect(past.headers.get('content-range')).toBe(`bytes */${file.length}`);
  });

  it('takes a new file piece by piece, as the app sends it from its own page', async () => {
    const pre = await fetch(`${base}/upload/drive/v3/files`, { method: 'OPTIONS', headers: { Origin: APP } });
    expect(pre.headers.get('access-control-allow-methods')).toContain('PUT');
    expect(pre.headers.get('access-control-allow-headers')).toContain('Content-Range');
    const drive = new DriveClient({ getToken: async () => 'demo-token' }, toFakeDrive(base));
    const bytes = new Uint8Array(256 * 1024 + 3).fill(200);
    const where = await drive.startUpload({ name: 'New.m4b', parentId: 'root', size: bytes.length, mimeType: 'audio/mp4' });
    const { signal } = new AbortController();
    expect(await drive.sendPiece(where, bytes.length, null, signal)).toEqual({ at: 0 });
    expect(await drive.sendPiece(where, bytes.length, { at: 0, bytes: new Blob([bytes.subarray(0, 256 * 1024)]) }, signal)).toEqual({ at: 256 * 1024 });
    const sent = await drive.sendPiece(where, bytes.length, { at: 256 * 1024, bytes: new Blob([bytes.subarray(256 * 1024)]) }, signal);
    const id = 'file' in sent ? sent.file.id : '';
    expect(Buffer.from(await (await get(`/drive/v3/files/${id}?alt=media`)).arrayBuffer()).equals(bytes)).toBe(true);
    await drive.setTrashed(id, true);
    await expect(drive.setTrashed('demo-lantern-m4b', true)).rejects.toMatchObject({ status: 403 });
  });

  /** Android's own HTTP client has no PATCH. */
  it('takes a POST that says it is a PATCH, as Google does', async () => {
    const drive = new DriveClient({ getToken: async () => 'demo-token' }, toFakeDrive(base));
    await drive.appDataPut('progress/y.json', '1');
    const list = (await (await get('/drive/v3/files?spaces=appDataFolder&fields=files(id,name)')).json()) as { files: { id: string; name: string }[] };
    const { id } = list.files.find((f) => f.name === 'progress/y.json')!;
    const update = (headers: Record<string, string>) =>
      fetch(`${base}/upload/drive/v3/files/${id}?uploadType=media`, {
        method: 'POST', body: '2', headers: { Authorization: 'Bearer any', 'Content-Type': 'application/json', ...headers },
      });
    expect((await update({ 'X-HTTP-Method-Override': 'PATCH' })).status).toBe(200);
    expect((await drive.appDataGet('progress/y.json'))!.text).toBe('2');
    expect((await update({ 'X-HTTP-Method-Override': 'DELETE' })).status).toBe(400);
  });

  it('serves the library and takes writes, to the app Drive client', async () => {
    const drive = new DriveClient({ getToken: async () => 'demo-token' }, toFakeDrive(base));
    expect((await drive.listChildren('root')).map((n) => n.name)).toEqual(['Audiobooks', 'Ebooks']);
    expect((await drive.listChildren('demo-ember')).length).toBe(3);
    const first = await drive.appDataPut('progress/x.json', '{"n":"é"}');
    expect(await drive.appDataGet('progress/x.json')).toEqual({ text: '{"n":"é"}', version: first.version });
    const second = await drive.appDataPut('progress/x.json', '{}');
    expect(second.version).not.toBe(first.version);
    expect((await drive.readRange('demo-salt-cover', 0, 4)).slice(1)).toEqual(new TextEncoder().encode('PNG'));
  });

  it('asks for a Bearer token, as Drive does, and logs none', async () => {
    logged.length = 0;
    for (const Authorization of ['', 'Bearer', 'Basic demo-token']) {
      const res = await get(AUDIO, { Authorization, Range: 'bytes=0-1' });
      expect(res.status, Authorization).toBe(401);
    }
    expect((await fetch(`${base}/upload/drive/v3/files?uploadType=multipart`, { method: 'POST', body: 'x' })).status).toBe(401);
    expect(logged.join(' ')).not.toContain('demo-token');
  });

  it('answers 500 when the fake itself fails, and logs no id', async () => {
    logged.length = 0;
    expect((await get('/drive/v3/files?q=secret-query')).status).toBe(500);
    expect((await get('/drive/v3/permissions/secret-id')).status).toBe(500);
    expect((await get(AUDIO, { Range: 'bytes=0-1' })).status).toBe(206);
    expect(logged).toEqual(['GET /drive/v3/files 500', 'GET /drive/v3/(other) 500', 'GET /drive/v3/files/:id 206']);
  });

  it('logs no id, name or token', async () => {
    logged.length = 0;
    await get(AUDIO, { Range: 'bytes=0-1', Authorization: 'Bearer demo-token' });
    await get("/drive/v3/files?q='demo-ember'%20in%20parents");
    expect(logged).toEqual(['GET /drive/v3/files/:id 206', 'GET /drive/v3/files 200']);
  });

  it('serves nothing but Drive and the test routes', async () => {
    for (const path of ['/', '/index.html', '/package.json', '/src/dev/demo.ts', '/@vite/client', '/demo/audio/chapters.m4b',
      '/drive/v3/../../package.json', '/drive/v3/%2e%2e/%2e%2e/package.json', '/drive/v3/files/..%2F..%2Fpackage.json']) {
      const res = await get(path);
      expect(res.status, path).toBe(404);
      expect(await res.text(), path).not.toContain('@bard');
    }
  });
});

describe('CORS', () => {
  const preflight = (origin: string) =>
    fetch(base + AUDIO, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Private-Network': 'true' },
    });

  it('lets the app in', async () => {
    const res = await preflight(APP);
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(APP);
    expect(res.headers.get('access-control-allow-methods')).toContain('PATCH');
    expect(res.headers.get('access-control-allow-headers')).toMatch(/Authorization.*Content-Type.*Range/);
    expect(res.headers.get('access-control-allow-private-network')).toBe('true');
    const answer = await get(AUDIO, { Origin: APP, Range: 'bytes=0-1' });
    expect(answer.headers.get('access-control-allow-origin')).toBe(APP);
    expect(answer.headers.get('access-control-expose-headers')).toContain('Content-Range');
  });

  it('lets no other page in', async () => {
    for (const origin of ['https://example.com', 'https://localhost.example.com', 'null']) {
      expect((await preflight(origin)).headers.get('access-control-allow-origin'), origin).toBeNull();
    }
  });
});

describe('test routes', () => {
  it('offline drops every Drive request until it is back', async () => {
    expect((await test('offline', { offline: true })).status).toBe(200);
    await expect(get(AUDIO, { Range: 'bytes=0-1' })).rejects.toThrow();
    await test('offline', { offline: false });
    expect((await get(AUDIO, { Range: 'bytes=0-1' })).status).toBe(206);
  });

  it('latency delays Drive answers', async () => {
    await test('latency', { ms: 250 });
    const from = Date.now();
    await get(AUDIO, { Range: 'bytes=0-1' });
    expect(Date.now() - from).toBeGreaterThanOrEqual(240);
  });

  it('write-progress writes the record as another device would', async () => {
    const drive = new DriveClient({ getToken: async () => 'demo-token' }, toFakeDrive(base));
    const record = { schemaVersion: 1, bookId: 'demo-salt', partOffsetMs: 5 };
    const first = (await (await test('write-progress', record)).json()) as { version: string };
    expect(await drive.appDataGet('progress/demo-salt.json')).toEqual({ text: JSON.stringify(record), version: first.version });
    const second = (await (await test('write-progress', { ...record, partOffsetMs: 6 })).json()) as { version: string };
    expect(second.version).not.toBe(first.version);
    expect(await drive.appDataList('progress/demo-salt')).toHaveLength(1);
  });

  it('replace-file puts the bytes of another file in its place', async () => {
    const whole = async (path: string) => Buffer.from(await (await get(path)).arrayBuffer());
    const [before, other] = [await whole(AUDIO), await whole(AUDIO.replace('demo-lantern-m4b', 'demo-salt-audio'))];
    expect(before.equals(other)).toBe(false);
    expect((await test('replace-file', { fileId: 'demo-lantern-m4b', from: 'demo-salt-audio' })).status).toBe(200);
    expect((await whole(AUDIO)).equals(other)).toBe(true);
    expect((await get(AUDIO, { Range: 'bytes=0-1' })).headers.get('content-range')).toBe(`bytes 0-1/${other.length}`);
    expect((await test('replace-file', { fileId: 'demo-lantern-m4b', from: 'nothing' })).status).toBe(400);
    expect((await test('replace-file', { fileId: 5 })).status).toBe(400);
  });

  it('replace-file makes a longer file of several copies', async () => {
    const whole = async (id: string) => Buffer.from(await (await get(AUDIO.replace('demo-lantern-m4b', id))).arrayBuffer());
    const once = await whole('demo-frost-audio');
    const longer = { fileId: 'demo-ember-1-audio', from: 'demo-frost-audio' };
    expect((await test('replace-file', { ...longer, times: 3 })).status).toBe(200);
    expect((await whole('demo-ember-1-audio')).equals(Buffer.concat([once, once, once]))).toBe(true);
    for (const times of [0, 1.5, 21, '2']) expect((await test('replace-file', { ...longer, times })).status, `${times}`).toBe(400);
  });

  it('has a book of two files, the first of one minute, beside the demo library', async () => {
    const whole = async (id: string) => Buffer.from(await (await get(AUDIO.replace('demo-lantern-m4b', id))).arrayBuffer());
    const books = (await (await get(`/drive/v3/files?q=${encodeURIComponent("'demo-root' in parents and trashed=false")}&fields=files(id)`)).json()).files;
    expect(books.map((f: { id: string }) => f.id)).toEqual(expect.arrayContaining(['demo-lantern', 'demo-harbour']));
    const inside = (await (await get(`/drive/v3/files?q=${encodeURIComponent("'demo-harbour' in parents and trashed=false")}&fields=files(id,name,size)`)).json()).files;
    inside.sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
    expect(inside.map((f: { name: string }) => f.name)).toEqual(['Far Harbour - Part 1.mp3', 'Far Harbour - Part 2.mp3']);
    const mp3 = await whole('demo-frost-audio');
    // 128 kbit/s: a minute is 960,000 bytes.
    expect((await whole('demo-harbour-1')).equals(mp3.subarray(0, 960_000))).toBe(true);
    expect((await whole('demo-harbour-2')).equals(mp3)).toBe(true);
    expect(inside.map((f: { size: string }) => f.size)).toEqual(['960000', String(mp3.length)]);
  });

  it('sends a file as slowly as it is told, and all of it', async () => {
    const FROST = '/drive/v3/files/demo-frost-audio?alt=media';
    const file = await readFile(join(process.cwd(), 'demo', 'audio', 'cbr-no-xing.mp3'));
    expect((await test('speed', { bytesPerSecond: 500_000 })).status).toBe(200);
    const began = performance.now();
    const res = await get(FROST, { Range: 'bytes=100-200099' });
    expect([res.status, res.headers.get('content-length')]).toEqual([206, '200000']);
    expect(Buffer.from(await res.arrayBuffer()).equals(file.subarray(100, 200_100))).toBe(true);
    expect(performance.now() - began).toBeGreaterThan(250);
    // Whoever has enough of it can go, and the others don't wait for that.
    const left = new AbortController();
    await fetch(base + FROST, { headers: SIGNED_IN, signal: left.signal });
    left.abort();
    await test('speed', { bytesPerSecond: 0 });
    expect((await (await get(FROST)).arrayBuffer()).byteLength).toBe(file.length);
  });

  /** As Drive does, and Bard compares it with what it downloaded. */
  it('says the md5 of a file, also of a replaced one', async () => {
    const md5 = async (id: string) => ((await (await get(`/drive/v3/files/${id}?fields=md5Checksum`)).json()) as { md5Checksum?: string }).md5Checksum;
    const sum = async (id: string) =>
      createHash('md5').update(Buffer.from(await (await get(`/drive/v3/files/${id}?alt=media`)).arrayBuffer())).digest('hex');
    expect(await md5('demo-frost-audio')).toBe(await sum('demo-frost-audio'));
    expect(await md5('demo-harbour-1')).toBe(await sum('demo-harbour-1'));
    await test('replace-file', { fileId: 'demo-thaw-audio', from: 'demo-frost-audio', times: 2 });
    expect(await md5('demo-thaw-audio')).toBe(await sum('demo-thaw-audio'));
  });

  it('refuses input that is not what a route takes', async () => {
    const bad: Array<[string, unknown]> = [
      ['offline', { offline: 'yes' }], ['offline', 'not json'], ['offline', null],
      ['latency', { ms: -1 }], ['latency', { ms: 1.5 }], ['latency', { ms: 3_600_000 }], ['latency', { ms: '5' }],
      ['speed', { bytesPerSecond: -1 }], ['speed', { bytesPerSecond: 'x' }],
      ['write-progress', []], ['write-progress', {}], ['write-progress', { bookId: '../settings' }],
      ['write-progress', { bookId: 'a/b' }], ['write-progress', { bookId: 5 }],
    ];
    for (const [route, body] of bad) expect((await test(route, body)).status, `${route} ${JSON.stringify(body)}`).toBe(400);
    expect((await test('offline', { offline: true }, 'text/plain')).status).toBe(415);
    expect((await test('write-progress', { bookId: 'b', pad: 'x'.repeat(100_000) })).status).toBe(413);
    expect((await get('/__test/offline')).status).toBe(405);
    expect((await test('reset', {})).status).toBe(404);
    expect((await get(AUDIO, { Range: 'bytes=0-1' })).status).toBe(206);
  });
});

describe('the demo app', () => {
  it('sends Drive requests to the PC, and nothing anywhere else', async () => {
    const sent: string[] = [];
    const fetchFn = toFakeDrive(FAKE_DRIVE_URL, async (input) => {
      sent.push(String(input));
      return new Response();
    });
    await fetchFn('https://www.googleapis.com/drive/v3/files?q=a');
    expect(sent).toEqual(['http://10.0.2.2:5190/drive/v3/files?q=a']);
    for (const url of ['https://oauth2.googleapis.com/token', 'https://www.googleapis.com.example.com/x', 'https://example.com/']) {
      await expect(fetchFn(url)).rejects.toThrow();
    }
    expect(sent).toHaveLength(1);
  });
});

describe('vite --mode fake-drive', () => {
  it('listens on this PC only, on port 5190 and no other', async () => {
    const config = await resolveConfig({ mode: 'fake-drive' }, 'serve');
    expect(config.server).toMatchObject({ host: '127.0.0.1', port: 5190, strictPort: true });
  });

  it('refuses to listen for other machines', async () => {
    await expect(createServer({ mode: 'fake-drive', server: { host: '0.0.0.0' }, logLevel: 'silent' })).rejects.toThrow('127.0.0.1');
  });

  it('answers as the fake Drive, and serves none of the app', async () => {
    const probe = createHttpServer();
    const port = Number(new URL(await listen(probe)).port);
    await new Promise((done) => probe.close(done));
    const vite = await createServer({ mode: 'fake-drive', server: { port }, logLevel: 'silent' });
    try {
      await vite.listen();
      const at = `http://127.0.0.1:${port}`;
      const audio = await fetch(at + AUDIO, { headers: { ...SIGNED_IN, Range: 'bytes=0-9', Origin: APP } });
      expect(audio.status).toBe(206);
      expect(audio.headers.get('access-control-allow-origin')).toBe(APP);
      const preflight = await fetch(at + AUDIO, { method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'GET' } });
      expect(preflight.headers.get('access-control-allow-origin')).toBeNull();
      for (const path of ['/', '/src/main.ts', '/package.json']) expect((await fetch(at + path)).status, path).toBe(404);
    } finally {
      await vite.close();
    }
  }, 60_000);
});

describe("Google's sign-in, for the demo Windows app", () => {
  const ask = (back: string) => fetch(`${base}/o/oauth2/v2/auth?${new URLSearchParams({ redirect_uri: back, state: 'my state' })}`, { redirect: 'manual' });
  const token = (form: Record<string, string>) => fetch(`${base}/token`, { method: 'POST', body: new URLSearchParams(form) });

  it('goes back to this PC only, and gives a token for the code and for the refresh token', async () => {
    const res = await ask('http://127.0.0.1:4321');
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get('location')!);
    expect([to.host, to.searchParams.get('state')]).toEqual(['127.0.0.1:4321', 'my state']);
    expect((await ask('https://example.com')).status).toBe(400);
    const code = to.searchParams.get('code')!;
    const first = await (await token({ grant_type: 'authorization_code', code, code_verifier: 'v' })).json();
    expect(first.access_token).toBeTruthy();
    expect((await token({ grant_type: 'authorization_code', code })).status).toBe(400);
    expect((await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token })).status).toBe(200);
    expect((await token({ grant_type: 'refresh_token', refresh_token: 'x' })).status).toBe(400);
  });
});
