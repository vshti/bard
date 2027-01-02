/**
 * Demo mode (plan 1.2 Task 1): the real app graph against an in-memory
 * Drive, in known states, with no Google account.
 *
 * Run with `pnpm -C apps/web dev:demo` and pick a scenario with
 * `?demo=library|empty|first-run|conflict|follow|offline|chapters|statistics|away|checkup|spoken` (default `library`).
 * Drive calls take 300 ms unless `?latency=0` (or another number of ms).
 *
 * Only reachable from `startApp()` behind `import.meta.env.MODE === 'demo'`,
 * so production builds drop this module, FakeDrive and the demo audio.
 */
import type { AudioFile } from '../core/reading/narration';
import { chapterFileId } from '../core/reading/units';
import { DEMO_AUTH_CHANNEL, DEMO_AUTH_DB_NAME } from '../platform/web/storageKeys';
import type { Book, DriveNode, EpubFile } from '../core/types';
import type { ProgressRecord } from '../core/sync/records';
import { DEFAULT_SETTINGS, type Settings } from '../core/sync/settingsStore';
import { SETTINGS_KEY } from '../app/settingsSync';
import type { KeyValueStore, PlaySource } from '../platform/types';
import { WebDownloads } from '../platform/web/downloads';
import { WebPkceAuth } from '../platform/web/auth';
import { TokenStore } from '../platform/web/tokenStore';
import { WebClips } from '../platform/web/clips';
import { WebPlayer } from '../platform/web/player';
import { hasPeers, webPeer } from '../platform/web/peer';
import { prepareCover } from '../platform/web/coverImage';
import { download } from '../platform/web/download';
import { createScreenLock } from '../platform/web/wakeLock';
import { BOOKS_DIR, MANIFEST_NAME } from '../platform/web/opfsPaths';
import type { CardBox } from '../core/link/meeting';
import { withRoots } from '../core/library/roots';
import { TREES_KEY, type KeptTrees } from '../core/library/scan';
import { startAppWith, type AppPlayer, type PlatformImpl } from '../app/compose';
import type { AppContext } from '../ui/stores/app';
import { FakeDrive } from './fakeDrive';
import { FakeAi } from './fakeAi';
import { demoTranscript, FakeScribe, saidBook } from './fakeScribe';
import { FakeHardcover } from './fakeHardcover';
import { MemFs } from './memFs';
import {
  addDemoFolders,
  buildDemoEbooks,
  buildDemoTree,
  chapterBook,
  checkupBooks,
  DEMO_SERIES,
  DEMO_AUDIO,
  DEMO_IDS,
  emptyDemoTree,
  type DemoAudio,
} from './demoLibrary';
import { demoStats } from './demoStats';

export { DEMO_IDS };

export type DemoScenario = 'library' | 'empty' | 'first-run' | 'conflict' | 'follow' | 'gone' | 'offline' | 'chapters' | 'statistics' | 'away' | 'sequel' | 'checkup' | 'spoken' | 'paired' | 'phone-writes';
const SCENARIOS: DemoScenario[] = ['library', 'empty', 'first-run', 'conflict', 'follow', 'gone', 'offline', 'chapters', 'statistics', 'away', 'sequel', 'checkup', 'spoken', 'paired', 'phone-writes'];

export interface DemoOptions {
  scenario: DemoScenario;
  /** Delay per Drive call (default 300 ms). */
  latencyMs?: number;
  /** `?adds`: Bard may add books already. */
  mayAdd?: boolean;
  /** Loads one static demo audio file (default: fetch `<base>demo/audio/<name>`). */
  loadAudio?: (name: DemoAudio) => Promise<Uint8Array>;
  /** Renders a cover PNG of the given hue (default: a canvas gradient), square or 2:3. */
  makeCover?: (hue: number, shape?: 'tall') => Promise<Uint8Array>;
  /** Replaces the service-worker wait (default: none — demo audio bypasses the SW). */
  awaitReady?: () => Promise<void>;
  /** Player (default: `WebPlayer`). */
  player?: AppPlayer;
}

const DEVICE_OTHER = { deviceId: 'demo-other-device', deviceName: 'Android' };
const DAY_MS = 86_400_000;

/** Reads `?demo=` and `?latency=` from the page URL. */
export function demoOptionsFromLocation(search: string): DemoOptions {
  const params = new URLSearchParams(search);
  const name = params.get('demo') as DemoScenario | null;
  const latency = Number(params.get('latency'));
  return {
    scenario: name && SCENARIOS.includes(name) ? name : 'library',
    latencyMs: params.has('latency') && Number.isFinite(latency) ? latency : 300,
    mayAdd: params.has('adds'),
  };
}

/** In-memory `KeyValueStore`: every demo load starts from the scenario's state. */
class MemoryStore implements KeyValueStore {
  private readonly map = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }
  async set<T>(key: string, v: T): Promise<void> {
    this.map.set(key, v);
  }
  async del(key: string): Promise<void> {
    this.map.delete(key);
  }
  async keys(prefix: string): Promise<string[]> {
    return [...this.map.keys()].filter((k) => k.startsWith(prefix));
  }
}

const demoAudioByFile = new Map<string, DemoAudio>();

/** Demo play sources: the static fixture audio, never `/stream/` (no service worker involved). */
export function demoSourcesFor(book: Book, base: string = import.meta.env.BASE_URL): PlaySource[] {
  return book.parts.map((part) => ({
    fileId: part.fileId,
    url: demoUrlOf(part.fileId, base),
  }));
}
const demoUrlOf = (fileId: string, base: string = import.meta.env.BASE_URL): string => `${base}demo/audio/${demoAudioByFile.get(fileId) ?? 'chapters.m4b'}`;

/** The demo's ebooks as they are in its Drive. */
const demoEbooks = new Map<string, Uint8Array>();
const demoSounds = new Map<string, string>();

/** The sound inside an ebook, taken out of it: the demo has no service worker that could. */
function demoNarration({ fileId: epubId }: EpubFile, audio: AudioFile[]): PlaySource[] {
  return audio.map(({ path, at, size, fileId: own }) => {
    const fileId = chapterFileId(epubId, path);
    if (own !== undefined) return { fileId, url: demoUrlOf(own) };
    let url = demoSounds.get(fileId);
    if (!url) {
      const bytes = demoEbooks.get(epubId)?.slice(at, at + size) ?? new Uint8Array();
      url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
      demoSounds.set(fileId, url);
    }
    return { fileId, url };
  });
}

async function defaultLoadAudio(name: DemoAudio): Promise<Uint8Array> {
  const res = await fetch(`${import.meta.env.BASE_URL}demo/audio/${name}`);
  if (!res.ok) throw new Error(`demo audio missing: ${name} (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/** A 96 px wide two-stop gradient in the given hue: vivid enough to drive the cover tint. */
async function defaultMakeCover(hue: number, shape?: 'tall'): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = 96;
  canvas.height = shape === 'tall' ? 144 : 96;
  const g = canvas.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, canvas.width, canvas.height);
  grad.addColorStop(0, `hsl(${hue} 75% 55%)`);
  grad.addColorStop(1, `hsl(${(hue + 25) % 360} 70% 35%)`);
  g.fillStyle = grad;
  g.fillRect(0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('canvas.toBlob failed'))), 'image/png'),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

function walk(node: DriveNode, fn: (n: DriveNode) => void): void {
  fn(node);
  for (const c of node.children ?? []) walk(c, fn);
}

function progress(bookId: string, fileId: string, positionMs: number, extra: Partial<ProgressRecord> = {}): ProgressRecord {
  return {
    schemaVersion: 1,
    bookId,
    partFileId: fileId,
    partOffsetMs: positionMs,
    bookPositionMs: positionMs,
    speed: 1,
    finished: false,
    // Hours, not days: then the sound begins 10 s before the place, which is still in its chapter.
    updatedAt: new Date(Date.now() - DAY_MS / 2).toISOString(),
    ...DEVICE_OTHER,
    ...extra,
  };
}

/** A returning user's settings with these folders, and their trees for the first paint (plan 1.2 Task 8). */
async function seedLibrary(drive: FakeDrive, kv: KeyValueStore, trees: DriveNode[], settings: Settings = DEFAULT_SETTINGS): Promise<void> {
  const chosen = withRoots(settings, trees.map((t) => t.id));
  putAppData(drive, 'settings.json', chosen);
  await kv.set(SETTINGS_KEY, chosen);
  const record: KeptTrees = { trees: Object.fromEntries(trees.map((t) => [t.id, structuredClone(t)])), gone: [] };
  await kv.set(TREES_KEY, record);
}

/** Seeds a Drive file into appDataFolder the way the app's own uploads would. */
function putAppData(drive: FakeDrive, name: string, value: unknown): void {
  drive.addFile('appDataFolder', { name, text: JSON.stringify(value) });
}

/** Plan 1.2 Task 8: a returning user's progress-view cache, for the first paint. */
async function seedView(kv: KeyValueStore, record: ProgressRecord): Promise<void> {
  await kv.set(`progressview/progress/${record.bookId}.json`, { version: 'demo-seed', record });
}

/** Builds the scenario's Drive, local store and downloads, then boots the real app. */
export async function startDemo(opts: DemoOptions): Promise<AppContext> {
  const loadAudio = opts.loadAudio ?? defaultLoadAudio;
  const makeCover = opts.makeCover ?? defaultMakeCover;
  const kv = new MemoryStore();
  Object.assign(window, { demoStore: kv }); // tests look at what was stored
  const fileSinks = new MemFs();
  // Final review: never the real auth record (the demo can run on the dev origin).
  const tokens = new TokenStore(DEMO_AUTH_DB_NAME, DEMO_AUTH_CHANNEL);
  let drive: FakeDrive;

  if (opts.scenario === 'empty') {
    const empty = emptyDemoTree();
    drive = new FakeDrive({ tree: empty });
    await seedLibrary(drive, kv, [empty]);
  } else {
    const audio = new Map<DemoAudio, Uint8Array>();
    for (const name of DEMO_AUDIO) audio.set(name, await loadAudio(name));
    const sizes = Object.fromEntries([...audio].map(([n, b]) => [n, b.length])) as Record<DemoAudio, number>;
    const { tree, audioFor, coverHues, others } = buildDemoTree(sizes, () => 0);
    const bytes = new Map<string, Uint8Array>(others);
    for (const [fileId, name] of audioFor) {
      bytes.set(fileId, audio.get(name)!);
      demoAudioByFile.set(fileId, name);
    }
    for (const [fileId, hue] of coverHues) bytes.set(fileId, await makeCover(hue));
    const ebooks = await buildDemoEbooks(bytes, makeCover, opts.scenario === 'sequel', opts.scenario === 'paired' || opts.scenario === 'phone-writes' ? saidBook() : undefined);
    walk(ebooks, ({ id, isFolder }) => void (!isFolder && demoEbooks.set(id, bytes.get(id)!)));
    if (opts.scenario === 'chapters') {
      const cover = await makeCover(330);
      const book = chapterBook(audio.get('vbr-xing.mp3')!, cover.length);
      tree.children!.push(book.node);
      bytes.set(book.audioId, book.bytes).set(book.coverId, cover);
      demoAudioByFile.set(book.audioId, 'vbr-xing.mp3');
    }
    if (opts.scenario === 'checkup') {
      for (const { node, audioId, bytes: sound } of checkupBooks(audio.get('cbr-no-xing.mp3')!)) {
        tree.children!.push(node);
        bytes.set(audioId, sound);
        demoAudioByFile.set(audioId, 'cbr-no-xing.mp3');
      }
      tree.children!.find((c) => c.id === 'demo-ember')!.children!.splice(1, 1); // book 2
    }
    walk(tree, (n) => {
      const b = bytes.get(n.id);
      if (b && !n.isFolder) n.size = String(b.length);
    });
    drive = new FakeDrive({ tree: [tree, ebooks], bytes });
    for (const folder of [tree, ebooks]) {
      folder.parentId = 'root';
      drive.getFileRecord(folder.id)!.parents = ['root'];
    }
    await addDemoFolders(drive, audio.get('cbr-no-xing.mp3')!);

    if (opts.scenario !== 'first-run') {
      // Plan 1.5: the `conflict` scenario shows the prompt.
      await seedLibrary(drive, kv, [tree, ebooks], { ...DEFAULT_SETTINGS, followLastPosition: opts.scenario !== 'conflict' });
      // `gone` (plan 1.6.1): it was heard in a file that is no longer there.
      const partial = progress(DEMO_IDS.partial, opts.scenario === 'gone' ? 'demo-gone-part' : DEMO_IDS.partial, 72_000);
      if (opts.scenario === 'spoken') Object.assign(partial, { partOffsetMs: 172_000, bookPositionMs: 172_000, updatedAt: new Date(Date.now() - 36 * DAY_MS).toISOString() });
      if (opts.scenario === 'conflict' || opts.scenario === 'follow') {
        // `follow` keeps the default settings, and there the iPad listened last.
        const ipadAgoMs = opts.scenario === 'follow' ? DAY_MS / 24 : 2 * DAY_MS;
        partial.pendingConflict = [
          {
            bookPositionMs: 140_000,
            partFileId: DEMO_IDS.partial,
            partOffsetMs: 140_000,
            deviceId: 'demo-ipad',
            deviceName: 'iPad',
            listenedAt: new Date(Date.now() - ipadAgoMs).toISOString(),
          },
        ];
      }
      putAppData(drive, `progress/${DEMO_IDS.partial}.json`, partial);
      await seedView(kv, partial);
      const saltFile = `${DEMO_IDS.finished}-audio`;
      const salt = progress(DEMO_IDS.finished, saltFile, 1_000, { finished: true });
      putAppData(drive, `progress/${DEMO_IDS.finished}.json`, salt);
      await seedView(kv, salt);
      const gone = progress(DEMO_IDS.unavailable, 'demo-gone-file', 600_000);
      putAppData(drive, `progress/${DEMO_IDS.unavailable}.json`, gone);
      // Plan 1.2 Task 5 (M6): the view cache remembers the title from when it was in the library.
      await kv.set(`progressview/progress/${DEMO_IDS.unavailable}.json`, {
        version: 'demo-seed',
        record: gone,
        lastTitle: 'The Vanished Atlas',
        lastAuthor: 'R. Ferro',
      });

      if (opts.scenario === 'statistics') {
        const { files, tidewater } = demoStats(new Date());
        for (const [name, text] of Object.entries(files)) putAppData(drive, name, JSON.parse(text));
        putAppData(drive, `progress/${DEMO_IDS.narrated}.json`, progress(DEMO_IDS.narrated, '', 0, tidewater));
      }

      // Two books of a series are read, and the third isn't begun.
      if (opts.scenario === 'sequel') {
        for (const id of DEMO_SERIES.slice(0, 2)) {
          const record = progress(id, '', 0, { finished: true });
          putAppData(drive, `progress/${id}.json`, record);
          await seedView(kv, record);
        }
      }

      // Five weeks since the narrated ebook was read, in its third chapter.
      if (opts.scenario === 'away') {
        const { tidewater } = demoStats(new Date());
        const at = new Date(Date.now() - 36 * DAY_MS).toISOString();
        const record = progress(DEMO_IDS.narrated, '', 0, { ...tidewater, updatedAt: at });
        putAppData(drive, `progress/${DEMO_IDS.narrated}.json`, record);
        await seedView(kv, record);
      }

      // An audiobook that is written down, and was left five weeks ago; and the Windows app's part, which writes others.
      if (opts.scenario === 'spoken' || opts.scenario === 'paired') {
        putAppData(drive, `transcripts/${DEMO_IDS.partial}.json`, demoTranscript(DEMO_IDS.partial, DEMO_IDS.partial, bytes.get(DEMO_IDS.partial)!.length));
      }

      // The Quiet Engine is already downloaded: manifest + bytes, as WebDownloads writes them.
      const quietFile = `${DEMO_IDS.downloaded}-audio`;
      const quietBytes = bytes.get(quietFile)!;
      const dir = `${BOOKS_DIR}/${DEMO_IDS.downloaded}`;
      const manifest = { schemaVersion: 1, parts: [{ fileId: quietFile, size: quietBytes.length }] };
      await (await fileSinks.open(`${dir}/${MANIFEST_NAME}`)).write(new TextEncoder().encode(JSON.stringify(manifest)), 0);
      await (await fileSinks.open(`${dir}/${quietFile}`)).write(quietBytes, 0);
    }
  }

  if (opts.scenario === 'first-run') {
    await tokens.clear();
  } else {
    await tokens.clear();
    await tokens.setCredentials({ clientId: 'demo-client.apps.googleusercontent.com', clientSecret: 'demo-secret-of-the-website' });
    await tokens.setTokens({
      accessToken: 'demo-access',
      expiresAt: Date.now() + 30 * DAY_MS,
      refreshToken: 'demo-refresh',
      ...(opts.mayAdd && { mayAdd: true }),
    });
  }

  await tokens.geminiKey().write(null); // all else that was kept is gone too

  drive.latencyMs = opts.latencyMs ?? 300;
  const hardcover = new FakeHardcover();
  hardcover.interval = 1;
  hardcover.pending = 1;
  const ai = new FakeAi();
  ai.latencyMs = opts.latencyMs ?? 600;
  // e2e hook: the tests read Drive's response counter. The badge shows at once, before boot.
  const player = opts.player ?? new WebPlayer();
  (globalThis as unknown as { __demo?: unknown }).__demo = { drive, hardcover, ai, player, scenario: opts.scenario };
  showBadge(opts.scenario);
  const platform: PlatformImpl = {
    saveFile: download,
    createStore: () => kv,
    geminiKey: () => tokens.geminiKey(),
    createAuth: ({ redirectUri, fetchFn, navigate }) => new WebPkceAuth(tokens, redirectUri, fetchFn, navigate),
    createDownloads: (d) => new WebDownloads(d, fileSinks),
    createPlayer: () => player,
    createClips: () => new WebClips(),
    usesServiceWorker: true,
    createScreenLock,
    prepareCover,
    sourcesFor: (book) => demoSourcesFor(book),
    narrationSources: demoNarration,
    ...(hasPeers() ? { links: { makePeer: webPeer } } : {}),
    ...(opts.scenario === 'spoken' ? { scribe: new FakeScribe() } : opts.scenario === 'phone-writes' ? { scribe: new FakeScribe(true) } : {}),
  };
  const ctx = await startAppWith({
    platform,
    deps: { fetchFn: drive.fetch, hardcoverFetch: hardcover.fetch, aiFetch: ai.fetch, kv, fileSinks, cards: demoCards() },
    awaitReady: opts.awaitReady ?? (async () => {}),
  });
  if (opts.scenario === 'offline') drive.offline = true;
  return ctx;
}

/** Each demo has a Drive of its own. A test that runs two of them gives both one place to meet: see `link.spec.ts`. */
function demoCards(): CardBox | undefined {
  const { meetAt } = window as unknown as { meetAt?: (what: string, name?: string, text?: string) => Promise<never> };
  return meetAt && { list: () => meetAt('list'), get: (name) => meetAt('get', name), put: (name, text) => meetAt('put', name, text), del: (name) => meetAt('del', name) };
}

function showBadge(scenario: DemoScenario): void {
  if (typeof document === 'undefined' || document.getElementById('demo-badge')) return;
  const badge = document.createElement('div');
  badge.id = 'demo-badge';
  badge.textContent = 'DEMO';
  badge.title = `Demo mode: ${scenario}`;
  badge.setAttribute('aria-hidden', 'true');
  badge.style.cssText =
    'position:fixed;top:6px;right:6px;z-index:100;padding:2px 6px;border-radius:4px;' +
    'font:600 10px/1.4 system-ui,sans-serif;letter-spacing:.08em;color:#14121f;background:#ffd166;pointer-events:none';
  document.body.appendChild(badge);
}
