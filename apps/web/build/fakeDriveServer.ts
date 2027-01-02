/**
 * Plan 3.1 Task 7: `FakeDrive` over HTTP, so that the demo Android app in the
 * emulator has a Drive to reach (`pnpm -C apps/web fake-drive`). It runs in the
 * Vite dev server of that mode only and is part of no build.
 *
 * Besides Drive's paths it has six routes for tests, all `POST` with JSON:
 *   /__test/offline         {"offline": true}  drops every Drive request
 *   /__test/latency         {"ms": 500}        delays every Drive answer
 *   /__test/speed           {"bytesPerSecond": n}  sends the bytes of files that slowly; 0 is at once
 *   /__test/write-progress  a progress record  writes it as another device would
 *   /__test/replace-file    {"fileId", "from"}  gives a file the bytes of another one, with "times"
 *                           that many copies of them: an MP3 goes on that much longer
 *   /__test/read-aloud      {"bookId", "parts": [{"fileId", "seconds"}]}  writes the text of an audiobook, as if
 *                           The Paper Compass were read in it
 *
 * For the demo Windows app (plan 2.1) it is Google's sign-in too: `/o/oauth2/v2/auth` allows everything at once, and
 * `/token` gives made-up tokens to anyone who has that code.
 *
 * As Drive does, it answers 401 to a request without a Bearer token; any token
 * will do, and none is logged.
 *
 * It reads its few files when it starts; no path from a request reaches the
 * file system.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Plugin } from 'vite';
import { FakeDrive, MY_DRIVE_ID } from '../src/dev/fakeDrive';
import { compassAloud } from '../src/dev/demoBooks';
import { buildDemoEbooks, buildDemoTree, DEMO_AUDIO, DEMO_EBOOKS_ROOT, DEMO_ROOT, type DemoAudio } from '../src/dev/demoLibrary';

const HOST = '127.0.0.1';
/** The origins of the app's own screens; no other page gets to read an answer. */
const APP_ORIGINS = new Set(['https://localhost', 'http://localhost', 'https://tauri.localhost']);
const DRIVE_PATH = /^\/(upload\/)?drive\/v3\//;
/** The paths the log names; an id stands as `:id`, and anything else as `(other)`, as it may hold one. */
const KNOWN_PATHS = /^(\/(?:upload\/)?drive\/v3\/)(?:(files|changes|changes\/startPageToken)|files\/[^/]*)$/;
const BEARER = /^Bearer \S+$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MOST_TEST_BYTES = 64 * 1024;
/** A piece of a book that is added has 4 MiB. */
const MOST_UPLOAD_BYTES = 5 * 1024 * 1024;
const MOST_LATENCY_MS = 30_000;
const MOST_COPIES = 20;
/** So many pieces a second of a file that is sent slowly. */
const PIECES = 10;

const fileAt = (path: string): Promise<Buffer> => readFile(fileURLToPath(new URL(path, import.meta.url)));

const md5Of = (bytes: Uint8Array): string => createHash('md5').update(bytes).digest('hex');

/** Every book of the demo library is one file. This one goes on in a second file after its first minute. */
function addBookOfTwoFiles(drive: FakeDrive, mp3: Uint8Array): void {
  const id = 'demo-harbour';
  const minute = (128_000 / 8) * 60;
  drive.addFile(DEMO_ROOT, { id, name: 'Far Harbour', mimeType: 'application/vnd.google-apps.folder' });
  [mp3.subarray(0, minute), mp3].forEach((bytes, i) => {
    drive.addFile(id, { id: `${id}-${i + 1}`, name: `Far Harbour - Part ${i + 1}.mp3`, mimeType: 'audio/mpeg', bytes });
    drive.getFileRecord(`${id}-${i + 1}`)!.md5 = md5Of(bytes);
  });
}

/** The only one in which somebody speaks: the beginning of Moby-Dick, read for LibriVox and free of all rights. */
function addSpokenBook(drive: FakeDrive, mp3: Uint8Array): void {
  drive.addFile(DEMO_ROOT, { id: 'demo-loomings', name: 'Loomings', mimeType: 'application/vnd.google-apps.folder' });
  drive.addFile('demo-loomings', { id: 'demo-loomings-1', name: 'Loomings.mp3', mimeType: 'audio/mpeg', bytes: mp3 });
  drive.getFileRecord('demo-loomings-1')!.md5 = md5Of(mp3);
}

/** The demo library's two folders, with its audio, a spoken book and a book of two files, in the Drive's top folder. Every cover is Bard's icon. */
export async function demoDrive(): Promise<FakeDrive> {
  const audio = new Map<DemoAudio, Uint8Array>();
  for (const name of DEMO_AUDIO) audio.set(name, await fileAt(`../demo/audio/${name}`));
  const cover = await fileAt('../public/icons/icon-192.png');
  const sizes = Object.fromEntries([...audio].map(([n, b]) => [n, b.length])) as Record<DemoAudio, number>;
  const { tree, audioFor, coverHues, others } = buildDemoTree(sizes, () => cover.length);
  const bytes = new Map<string, Uint8Array>(others);
  for (const [fileId, name] of audioFor) bytes.set(fileId, audio.get(name)!);
  for (const fileId of coverHues.keys()) bytes.set(fileId, cover);
  const ebooks = await buildDemoEbooks(bytes, async () => cover);
  const drive = new FakeDrive({ tree: [tree, ebooks], bytes });
  for (const id of [DEMO_ROOT, DEMO_EBOOKS_ROOT]) drive.getFileRecord(id)!.parents = ['root', MY_DRIVE_ID];
  for (const [fileId, data] of bytes) drive.getFileRecord(fileId)!.md5 = md5Of(data);
  addSpokenBook(drive, await fileAt('../demo/audio/loomings.mp3'));
  addBookOfTwoFiles(drive, audio.get('cbr-no-xing.mp3')!);
  drive.clock = Date.now;
  return drive;
}

/** The whole body, or null when it is larger than `most`. */
async function bodyOf(req: IncomingMessage, most: number): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length <= most) chunks.push(chunk);
  }
  return length <= most ? Buffer.concat(chunks) : null;
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  res.statusCode = status;
  if (body !== undefined) res.setHeader('Content-Type', 'application/json');
  res.end(body === undefined ? undefined : JSON.stringify(body));
}

/** How fast each fake Drive sends its files, in bytes a second; at once without one. */
const speeds = new WeakMap<FakeDrive, number>();

/** What a test route does with its input; undefined when the input is not what it takes. */
const TEST_ROUTES: Record<string, (drive: FakeDrive, input: Record<string, unknown>) => object | undefined> = {
  offline: (drive, { offline }) => {
    if (typeof offline !== 'boolean') return undefined;
    drive.offline = offline;
    return {};
  },
  latency: (drive, { ms }) => {
    if (!Number.isInteger(ms) || (ms as number) < 0 || (ms as number) > MOST_LATENCY_MS) return undefined;
    drive.latencyMs = ms as number;
    return {};
  },
  speed: (drive, { bytesPerSecond }) => {
    if (!Number.isInteger(bytesPerSecond) || (bytesPerSecond as number) < 0) return undefined;
    speeds.set(drive, bytesPerSecond as number);
    return {};
  },
  'write-progress': (drive, record) => {
    const { bookId } = record;
    if (typeof bookId !== 'string' || !SAFE_ID.test(bookId)) return undefined;
    const name = `progress/${bookId}.json`;
    const text = JSON.stringify(record);
    if (drive.appData(name)) drive.writeAppData(name, text);
    else drive.addFile('appDataFolder', { name, text });
    return { version: drive.appData(name)!.version };
  },
  'read-aloud': (drive, { bookId, parts }) => {
    if (typeof bookId !== 'string' || !SAFE_ID.test(bookId) || !Array.isArray(parts)) return undefined;
    const files = (parts as Array<{ fileId: string; seconds: number }>).map(({ fileId, seconds }) => ({ file: drive.getFileRecord(fileId), seconds }));
    if (files.some(({ file, seconds }) => !file || !(seconds > 0 && seconds < 3600))) return undefined;
    const lines = compassAloud(files.map(({ seconds }) => seconds));
    const text = JSON.stringify({
      schemaVersion: 1,
      bookId,
      updatedAt: new Date(0).toISOString(),
      parts: files.map(({ file, seconds }, i) => ({ fileId: file!.id, size: Number(file!.size), toMs: seconds * 1000, whole: true, lines: lines[i] })),
    });
    const name = `transcripts/${bookId}.json`;
    if (drive.appData(name)) drive.writeAppData(name, text);
    else drive.addFile('appDataFolder', { name, text });
    return {};
  },
  'replace-file': (drive, { fileId, from, times = 1 }) => {
    const [file, other] = [fileId, from].map((id) => (typeof id === 'string' ? drive.getFileRecord(id) : undefined));
    if (!file || !other?.bytes) return undefined;
    if (!Number.isInteger(times) || (times as number) < 1 || (times as number) > MOST_COPIES) return undefined;
    file.bytes = Buffer.concat(Array<Uint8Array>(times as number).fill(other.bytes));
    file.size = String(file.bytes.length);
    file.md5 = md5Of(file.bytes);
    return {};
  },
};

async function testRoute(drive: FakeDrive, name: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const route = Object.hasOwn(TEST_ROUTES, name) ? TEST_ROUTES[name] : undefined;
  if (!route) return send(res, 404);
  if (req.method !== 'POST') return send(res, 405);
  // A page elsewhere can post plain text without asking first, but not JSON.
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return send(res, 415);
  const text = (await bodyOf(req, MOST_TEST_BYTES))?.toString();
  if (text === undefined) return send(res, 413);
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    return send(res, 400);
  }
  const done = input && typeof input === 'object' && !Array.isArray(input) ? route(drive, input as Record<string, unknown>) : undefined;
  return done ? send(res, 200, done) : send(res, 400);
}

async function driveRequest(drive: FakeDrive, req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Offline, nothing is answered at all.
  if (!drive.offline && !BEARER.test(req.headers.authorization ?? '')) return send(res, 401);
  // Android's own HTTP client has no PATCH, and Google takes it this way too.
  const patch = req.method === 'POST' && req.headers['x-http-method-override'] === 'PATCH';
  const method = patch ? 'PATCH' : (req.method ?? 'GET');
  let body: string | Uint8Array<ArrayBuffer> | undefined;
  if (method === 'POST' || method === 'PATCH' || method === 'PUT') {
    const all = await bodyOf(req, MOST_UPLOAD_BYTES);
    if (all === null) return send(res, 413);
    body = method === 'PUT' ? new Uint8Array(all) : all.toString();
  }
  const headers: Record<string, string> = {};
  if (req.headers.range) headers.Range = req.headers.range;
  for (const name of ['content-type', 'content-range', 'x-upload-content-length']) {
    const value = req.headers[name];
    if (typeof value === 'string') headers[name] = value;
  }
  let answer: Response;
  try {
    // The host is fixed here, so the request's path cannot choose another one.
    answer = await drive.fetch(`https://www.googleapis.com${req.url}`, { method, headers, body });
  } catch (error) {
    // Offline is a dropped connection, as a lost network is; anything else is a fault of the fake.
    if (!drive.offline) throw error;
    req.socket.destroy();
    return;
  }
  const bytes = Buffer.from(await answer.arrayBuffer());
  res.statusCode = answer.status;
  answer.headers.forEach((value, name) => res.setHeader(name, value));
  res.setHeader('Content-Length', bytes.length);
  if (method === 'GET' && /[?&]alt=media\b/.test(req.url ?? '')) await sendSlowly(drive, res, bytes);
  res.end(res.headersSent ? undefined : bytes);
}

/** Does nothing when files go at once. The speed can change meanwhile. */
async function sendSlowly(drive: FakeDrive, res: ServerResponse, bytes: Buffer): Promise<void> {
  if (!speeds.get(drive)) return;
  for (let from = 0; from < bytes.length && !res.destroyed;) {
    const speed = speeds.get(drive);
    const to = speed ? from + Math.ceil(speed / PIECES) : bytes.length;
    if (!res.write(bytes.subarray(from, to))) await Promise.race([once(res, 'drain'), once(res, 'close')]);
    from = to;
    if (from < bytes.length) await sleep(1_000 / PIECES);
  }
}

const CODE = 'demo-code';

/** Only back to this PC. */
function allow(req: IncomingMessage, res: ServerResponse): void {
  const query = new URL(req.url ?? '', `http://${HOST}`).searchParams;
  const back = query.get('redirect_uri') ?? '';
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(back)) return send(res, 400);
  res.setHeader('Location', `${back}/?${new URLSearchParams({ state: query.get('state') ?? '', code: CODE })}`);
  send(res, 302);
}

async function giveToken(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const form = new URLSearchParams((await bodyOf(req, MOST_TEST_BYTES))?.toString() ?? '');
  const first = form.get('grant_type') === 'authorization_code';
  if (first ? form.get('code') !== CODE || !form.get('code_verifier') : form.get('refresh_token') !== 'demo-refresh') return send(res, 400, { error: 'invalid_grant' });
  send(res, 200, { access_token: 'demo-token', expires_in: 3600, ...(first ? { refresh_token: 'demo-refresh' } : {}) });
}

async function handle(drive: FakeDrive, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const { origin } = req.headers;
  if (origin && APP_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Location, Range');
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range, Content-Range, X-Upload-Content-Type, X-Upload-Content-Length');
      // The WebView asks this before a page reaches into the local network.
      if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
  }
  if (req.method === 'OPTIONS') return send(res, 204);
  const path = (req.url ?? '').split('?')[0]!;
  if (path === '/o/oauth2/v2/auth' && req.method === 'GET') return allow(req, res);
  if (path === '/token' && req.method === 'POST') return giveToken(req, res);
  if (path.startsWith('/__test/')) return testRoute(drive, path.slice('/__test/'.length), req, res);
  // Dots can lead out of Drive's paths, and there is nothing outside them.
  if (!DRIVE_PATH.test(path) || !DRIVE_PATH.test(new URL(`https://www.googleapis.com${path}`).pathname)) return send(res, 404);
  return driveRequest(drive, req, res);
}

/** Answers every request; `log` gets one line for each, without ids, names or tokens. */
export function fakeDriveHandler(drive: FakeDrive, log?: (line: string) => void) {
  return (req: IncomingMessage, res: ServerResponse): void => {
    const path = (req.url ?? '').split('?')[0]!;
    const drivePath = KNOWN_PATHS.exec(path);
    const kind = drivePath
      ? `${drivePath[1]}${drivePath[2] ?? 'files/:id'}`
      : DRIVE_PATH.test(path) ? '/drive/v3/(other)' : path.startsWith('/__test/') ? '/__test' : '(other)';
    res.on('close', () => log?.(`${req.method} ${kind} ${res.writableFinished ? res.statusCode : 'dropped'}`));
    handle(drive, req, res).catch(() => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
  };
}

/** The dev server of `--mode fake-drive` answers as the fake Drive and serves nothing of the app. */
export function fakeDriveServer(): Plugin {
  return {
    name: 'bard-fake-drive',
    apply: 'serve',
    async configureServer(server) {
      if (server.config.server.host !== HOST) throw new Error(`fake-drive listens on ${HOST} only`);
      // Added before Vite's own handlers and never passing on, so no file of the project is served.
      server.middlewares.use(fakeDriveHandler(await demoDrive(), (line) => console.log(line)));
    },
  };
}

export const FAKE_DRIVE_SERVER = { host: HOST, port: 5190, strictPort: true, cors: false, hmr: false };
