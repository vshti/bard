// @vitest-environment jsdom
/**
 * Plan 1.6 Task 3: book edits show everywhere, on every device, while the
 * index, the positions and the files in Drive stay as they were.
 */
import { Blob as NodeBlob } from 'node:buffer';
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFRESH_INTERVAL_MS } from '../../src/app/lifecycle';
import { changeEdits, chapterKey, type EditChange } from '../../src/core/library/edits';
import type { IndexEntry } from '../../src/core/library/index';
import { LibraryIndex } from '../../src/core/library/index';
import { TREES_KEY } from '../../src/core/library/scan';
import type { CoverImage } from '../../src/core/sync/editStore';
import type { DriveNode } from '../../src/core/types';
import { filterBooks, orderedSeriesBooks } from '../../src/ui/libraryView';
import {
  controllerState,
  coverUrls,
  downloadedIds,
  indexEntries,
  knownTitles,
  library,
  openAndShow,
  progressByBook,
} from '../../src/ui/stores/app';
import { ids, ownerLibrary } from '../fixtures/library-tree';
import { BOOK, bootDevice, newDevice, openPlain, remoteRecord, totalMs, type Device } from './devices';
import { FakeDrive } from './fakeDrive';
import { freshIndexedDB, type BootedApp } from './harness';

const TRESS = 'Tress of the Emerald Sea';
/** Has a cover file of its own. */
const ALLOY = ids.alloy;
/** 21 parts, so 21 chapters; alone in its series. */
const EMPIRE = ids.finalEmpire;

const image = (...bytes: number[]): CoverImage => ({ mime: 'image/jpeg', data: new Uint8Array(bytes) });
const shown = (id = BOOK) => get(library).books[id]!;
const entryOf = (id = BOOK) => get(indexEntries)[id]!;
const search = (text: string): string[] =>
  filterBooks(
    { library: get(library), index: get(indexEntries), progress: get(progressByBook), downloaded: get(downloadedIds) },
    'all',
    text,
  ).map((b) => b.id);

/** What every object URL stands for. */
let blobs: Map<string, Blob>;
async function bytesAt(url: string | undefined): Promise<number[] | null> {
  const blob = url && blobs.get(url);
  return blob ? [...new Uint8Array(await blob.arrayBuffer())].slice(0, 3) : null;
}
const coverBytes = (id: string) => bytesAt(get(coverUrls)[id]);
const ORIGINAL = [0, 0, 0]; // the fixture's cover file is all zeros

let drive: FakeDrive;
beforeEach(() => {
  drive = new FakeDrive();
  blobs = new Map();
  vi.stubGlobal('Blob', NodeBlob); // jsdom's own doesn't survive IndexedDB
  vi.spyOn(console, 'warn').mockImplementation(() => {}); // syncs that fail offline
  Object.assign(URL, {
    createObjectURL: (blob: Blob) => {
      const url = `blob:${blobs.size + 1}`;
      blobs.set(url, blob);
      return url;
    },
    revokeObjectURL: () => {},
  });
});

/** Every test: the library's files were only read. */
afterEach(() => {
  const files: string[] = [];
  const walk = (n: DriveNode): void => {
    files.push(n.id);
    n.children?.forEach(walk);
  };
  walk(ownerLibrary);
  const writes = drive.requests.filter((r) => r.method !== 'GET').map((r) => new URL(r.url).pathname.split('/').at(-1)!);
  expect(files.filter((id) => writes.includes(id))).toEqual([]);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Another device's edits, straight into Drive. */
function fromElsewhere(bookId: string, change: EditChange, at = new Date()): void {
  const name = `edits/${bookId}.json`;
  const text = JSON.stringify(changeEdits(undefined, bookId, change, at));
  if (drive.appData(name)) drive.writeAppData(name, text);
  else drive.addFile('appDataFolder', { name, text });
}

/** Until every book has been read once. */
/** That waits while a book is opened, and for 3 s after. */
const PRIMED = { timeout: 5_000 };
async function primed(): Promise<void> {
  await vi.waitFor(() => expect(Object.keys(get(indexEntries)).length).toBe(Object.keys(get(library).books).length), PRIMED);
}

const refocus = (): void => void document.dispatchEvent(new Event('visibilitychange'));

function gate(): { until: Promise<void>; open: () => void } {
  let open!: () => void;
  const until = new Promise<void>((resolve) => (open = resolve));
  return { until, open };
}

it('details go to a record of their own, and show on both devices', async () => {
  const a = await bootDevice(drive, newDevice('A'));
  await primed();
  await a.ctx.services.saveBookEdit(BOOK, { genres: { value: ['Cosy'] }, narrator: { value: 'Uncommon Voice' }, year: { value: null } });
  expect(entryOf().meta).toMatchObject({ genres: ['Cosy'], narrator: 'Uncommon Voice', year: null });
  expect(a.ctx.edits.all()[BOOK]).toBeUndefined();
  await a.ctx.syncEdits();

  const b = await bootDevice(drive, newDevice('B'));
  await vi.waitFor(() => expect(entryOf()?.meta.genres).toEqual(['Cosy']));
  await primed();
  expect(search('uncommon voice')).toEqual([BOOK]);
  expect((await b.ctx.services.bookForEdit(BOOK)).details).toMatchObject({ genres: { file: null, own: 'Cosy' }, year: { own: '' }, moods: { own: null } });
  await b.ctx.services.saveBookEdit(BOOK, { genres: null });
  expect(entryOf().meta.genres).toBeUndefined();
});

describe('names', () => {
  it('an edit made on A shows on B after B starts', async () => {
    const a = await bootDevice(drive, newDevice('A'));
    await primed();
    const key = chapterKey(a.ctx.index.entry(shown(EMPIRE))!, 2);
    await a.ctx.services.saveBookEdit(EMPIRE, {
      title: { value: 'Mistborn One' },
      author: { value: 'Writer Unique' },
      series: { value: { id: ids.dcc, title: 'Dungeon Crawler Carl' } },
      seriesIndex: { value: 0 },
      chapters: { [key]: { value: 'The Third Part' } },
    });
    await a.ctx.syncEdits();

    await bootDevice(drive, newDevice('B'));
    await vi.waitFor(() => expect(shown(EMPIRE).title).toBe('Mistborn One'));
    await primed();
    expect(orderedSeriesBooks(get(library), ids.dcc)[0]!.id).toBe(EMPIRE);
    expect(get(library).series[ids.mistborn]).toBeUndefined(); // nothing left in it
    expect(search('writer unique')).toEqual([EMPIRE]);
    expect(entryOf(EMPIRE).chapters.slice(1, 4).map((c) => c.title)).toEqual(['Part 2', 'The Third Part', 'Part 4']);
  });

  it('shows on the first paint offline', async () => {
    const device = newDevice('A');
    const first = await bootDevice(drive, device);
    await primed();
    await first.ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' }, author: { value: 'B. S.' } });
    await first.ctx.index.save();
    drive.offline = true;
    const painted = new Set<string | undefined>();
    const stop = library.subscribe((lib) => painted.add(lib.books[BOOK]?.title));
    painted.clear(); // the first device's
    const keys = device.kv.keys.bind(device.kv);
    vi.spyOn(device.kv, 'keys').mockImplementation(async (prefix) => {
      if (prefix.startsWith('bard-edits')) await new Promise((r) => setTimeout(r, 30));
      return keys(prefix);
    });
    const app = await bootDevice(drive, device, { awaitNetwork: false });
    stop();
    expect([...painted]).toEqual([undefined, 'Tress!']); // the original never flashes by
    expect(entryOf().meta).toMatchObject({ title: 'Tress!', author: 'B. S.' });
    await app.ctx.startupNetwork();
    expect(shown().title).toBe('Tress!');
  });

  it('starts all the same when the edits on the device cannot be read, and shows them at the next sync', async () => {
    const device = newDevice('A');
    const first = await bootDevice(drive, device);
    await first.ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    await first.ctx.syncEdits();
    const keys = device.kv.keys.bind(device.kv);
    let broken = true;
    vi.spyOn(device.kv, 'keys').mockImplementation(async (prefix) => {
      if (broken && prefix.startsWith('bard-edits')) throw new Error('storage');
      return keys(prefix);
    });
    const app = await bootDevice(drive, device);
    expect(shown().title).toBe(TRESS);
    broken = false;
    await app.ctx.syncEdits();
    expect(shown().title).toBe('Tress!');
  });

  it('survives a rescan and a rebuilt index, which keeps the original names (Review Focus 4)', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' }, author: { value: 'B. S.' } });

    const ensure = vi.spyOn(ctx.index, 'ensure');

    // The same file with new content: scanned again, read again.
    drive.getFileRecord(BOOK)!.md5 = 'changed';
    const before = ctx.index.entry(shown())!.partsKey;
    await ctx.local.del(TREES_KEY);
    await ctx.buildFromTrees((await ctx.scanner.refresh([ids.root])).trees);
    ctx.primeCovers();
    await vi.waitFor(() => expect(ctx.index.entry(shown())!.partsKey).not.toBe(before));
    // The screens hand over edited books.
    await ctx.openBook(shown());
    await ctx.services.bookForEdit(BOOK);
    await ctx.index.save();
    const given = ensure.mock.calls.map(([book]) => book).filter((b) => b.id === BOOK);
    expect(given.map((b) => b.title)).toEqual(given.map(() => TRESS));

    expect(shown().title).toBe('Tress!');
    expect(entryOf().meta).toMatchObject({ title: 'Tress!', author: 'B. S.' });
    const saved = drive.appData('library-index.json')!.text;
    expect(saved).toContain(TRESS);
    expect(saved).not.toContain('Tress!');
    expect(saved).not.toContain('B. S.');
  });

  it('a save during a rebuild, and two rebuilds at once: the latest of both shows', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    const tree = (await ctx.scanner.cached([ids.root])).trees[0]!;
    const newer: DriveNode = { ...tree, children: tree.children!.filter((n) => n.id !== 'f-tww') };
    const held = gate();
    const get0 = ctx.remote.get.bind(ctx.remote);
    let hold = true;
    vi.spyOn(ctx.remote, 'get').mockImplementation(async (name) => {
      if (hold && name === 'overrides.json') {
        hold = false;
        await held.until;
      }
      return get0(name);
    });
    const slow = ctx.buildFromTrees([tree]);
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    await ctx.buildFromTrees([newer]);
    held.open();
    await slow;
    expect(shown().title).toBe('Tress!');
    expect(get(library).books['f-tww']).toBeUndefined();
  });

  it('a moved book is found by the name its series has now, not the one stored with the edit', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    await ctx.services.saveBookEdit(BOOK, { series: { value: { id: ids.dcc, title: 'Dungeon Crawler Carl' } } });
    drive.renameFile(ids.dcc, 'Carl and Donut');
    await ctx.refreshLibrary();
    expect(entryOf().meta.series).toBe('Carl and Donut');
    expect(search('dungeon crawler')).toEqual(['f-dcc-01']); // its own file name
  });

  it('a book that has left the library is still called by its edited name', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await openPlain({ ctx } as BootedApp);
    await ctx.controller.seekBook(60_000);
    await ctx.controller.saveNow();
    await ctx.requestFlush();
    await ctx.loadProgress();
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    drive.trashFile(BOOK);
    await ctx.refreshLibrary();
    expect(get(library).books[BOOK]).toBeUndefined();
    expect(get(knownTitles)[BOOK]?.title).toBe('Tress!');
    await ctx.loadProgress();
    expect(get(knownTitles)[BOOK]?.title).toBe('Tress!');
    await ctx.services.saveBookEdit(BOOK, { title: null });
    expect(get(knownTitles)[BOOK]?.title).toBe(TRESS);
  });
});

describe('the open book', () => {
  it('an edit from another device reaches it while it plays, without moving it (Review Focus 2)', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('A'));
    await openPlain({ ctx } as BootedApp);
    await ctx.controller.seekBook(Math.round(totalMs() * 0.3));
    player.emitState('playing');
    await ctx.controller.saveNow();
    await ctx.requestFlush();
    const before = { calls: [...player.calls], state: get(controllerState), record: remoteRecord(drive) };

    fromElsewhere(BOOK, { title: { value: 'Tress!' }, author: { value: 'B. S.' } });
    await ctx.syncEdits();
    await vi.waitFor(() => expect(player.metadata).toMatchObject({ title: 'Tress!', album: 'Tress!', artist: 'B. S.' }));
    expect(entryOf().chapters[0]!.title).toBe('Tress!');
    expect({ calls: player.calls, state: get(controllerState), record: remoteRecord(drive) }).toEqual(before);
  });

  it('opens with its edited names, also when the edit comes while it opens', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('A'));
    await primed();
    const held = gate();
    const ensure = ctx.index.ensure.bind(ctx.index);
    vi.spyOn(ctx.index, 'ensure').mockImplementation(async (book) => {
      await held.until;
      return ensure(book);
    });
    const opening = ctx.openBook(shown());
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    held.open();
    await opening;
    expect(player.metadata).toMatchObject({ title: 'Tress!', album: 'Tress!' });
  });
});

describe('covers', () => {
  it('an edited cover shows in the app and on the lock screen; reset brings the original back', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('A'));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual(ORIGINAL));
    await openAndShow(shown(ALLOY));
    await vi.waitFor(async () => expect(await bytesAt(player.metadata?.artworkUrl)).toEqual(ORIGINAL));

    await ctx.services.saveBookEdit(ALLOY, {}, image(7, 8, 9));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]));
    await vi.waitFor(async () => expect(await bytesAt(player.metadata?.artworkUrl)).toEqual([7, 8, 9]));
    expect((await ctx.services.bookForEdit(ALLOY)).coverEdited).toBe(true);
    ctx.primeCovers(); // what a rescan does
    await new Promise((r) => setTimeout(r, 50));
    expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]);

    await ctx.services.saveBookEdit(ALLOY, { cover: null });
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual(ORIGINAL));
    await vi.waitFor(async () => expect(await bytesAt(player.metadata?.artworkUrl)).toEqual(ORIGINAL));
    expect((await ctx.services.bookForEdit(ALLOY)).coverEdited).toBe(false);
  });

  it('a cover found on Open Library shows on another device too, and the site hears nothing of the account', async () => {
    const asked = vi.fn(async (url: string, _init: RequestInit) =>
      url.includes('/search.json')
        ? new Response(JSON.stringify({ docs: [{ cover_i: 11, title: 'Alloy' }] }))
        : new Response(new Uint8Array([4, 5, 6]), { headers: { 'content-type': 'image/jpeg' } }),
    );
    vi.stubGlobal('fetch', asked);
    const { ctx } = await bootDevice(drive, newDevice('A'));
    expect(asked).not.toHaveBeenCalled(); // before a press
    const [found] = await ctx.services.findCovers('alloy');
    const picture = await ctx.services.fetchCover(found!);
    expect(asked.mock.calls.map(([url]) => new URL(url).host)).toEqual(['openlibrary.org', 'covers.openlibrary.org']);
    expect(asked.mock.calls.some(([, init]) => 'headers' in init)).toBe(false);
    await ctx.services.saveBookEdit(ALLOY, {}, image(...new Uint8Array(await picture.arrayBuffer())));
    await ctx.syncEdits();

    await bootDevice(drive, newDevice('B'));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([4, 5, 6]));
  });

  it('gives the original while the edited one shows (plan 1.6 Task 4)', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    await ctx.services.saveBookEdit(ALLOY, {}, image(7, 8, 9));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]));
    const original = await ctx.services.originalCover(ALLOY);
    expect([...new Uint8Array(await original!.arrayBuffer())].slice(0, 3)).toEqual(ORIGINAL);
    expect(await ctx.services.originalCover(BOOK)).toBeNull();
  });

  it('reset leaves no cover on a book that has none of its own', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('A'));
    await openPlain({ ctx } as BootedApp);
    await ctx.services.saveBookEdit(BOOK, {}, image(7, 8, 9));
    await vi.waitFor(async () => expect(await bytesAt(player.metadata?.artworkUrl)).toEqual([7, 8, 9]));
    await ctx.services.saveBookEdit(BOOK, { cover: null });
    await vi.waitFor(() => expect(get(coverUrls)[BOOK]).toBeUndefined());
    await vi.waitFor(() => expect(player.metadata?.artworkUrl).toBeUndefined());
  });

  it('a missing image shows the original until a later sync finds it, also when nothing else changed', async () => {
    const { ctx, player } = await bootDevice(drive, newDevice('A'));
    await primed();
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual(ORIGINAL));
    await openAndShow(shown(ALLOY));
    await vi.waitFor(async () => expect(await bytesAt(player.metadata?.artworkUrl)).toEqual(ORIGINAL));
    const asked = vi.spyOn(ctx.edits, 'cover');
    const name = `${ALLOY}-1000.jpg`;
    fromElsewhere(ALLOY, { cover: { value: name } });
    await ctx.syncEdits();
    await vi.waitFor(() => expect(asked).toHaveBeenCalledWith(name));
    await new Promise((r) => setTimeout(r, 50)); // every try is over
    for (const { value } of asked.mock.settledResults) expect(value).toBeNull();
    expect(await coverBytes(ALLOY)).toEqual(ORIGINAL);

    drive.addFile('appDataFolder', { name: `edit-covers/${name}`, text: btoa('\x07\x08\x09') });
    await ctx.syncEdits();
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]));
    await vi.waitFor(async () => expect(await bytesAt(player.metadata?.artworkUrl)).toEqual([7, 8, 9]));
  });

  it('a slow older image never replaces a newer choice', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual(ORIGINAL));
    const cover = ctx.edits.cover.bind(ctx.edits);
    const held = gate();
    let first = true;
    vi.spyOn(ctx.edits, 'cover').mockImplementation(async (name) => {
      const found = await cover(name);
      if (first) {
        first = false;
        await held.until;
      }
      return found;
    });
    await ctx.services.saveBookEdit(ALLOY, {}, image(1, 1, 1)); // stays under way
    await ctx.services.saveBookEdit(ALLOY, {}, image(2, 2, 2));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([2, 2, 2]));
    held.open();
    await new Promise((r) => setTimeout(r, 20));
    expect(await coverBytes(ALLOY)).toEqual([2, 2, 2]);
  });

  it('while an edited cover comes from Drive the original shows, and then gives way', async () => {
    const name = `${ALLOY}-1000.jpg`;
    drive.addFile('appDataFolder', { name: `edit-covers/${name}`, text: btoa('\x07\x08\x09') });
    fromElsewhere(ALLOY, { cover: { value: name } });
    const held = gate();
    const get0 = drive.fetch;
    Object.defineProperty(drive, 'fetch', {
      value: (async (input, init) => {
        if (String(input).includes(`${drive.appDataId(`edit-covers/${name}`)}?alt=media`)) await held.until;
        return get0(input, init);
      }) as typeof fetch,
    });
    const b = await bootDevice(drive, newDevice('B'));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual(ORIGINAL));
    await openAndShow(shown(ALLOY));
    held.open();
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]));
    await vi.waitFor(async () => expect(await bytesAt(b.player.metadata?.artworkUrl)).toEqual([7, 8, 9]));
    await new Promise((r) => setTimeout(r, 250));
    expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]);
  });

  it('an edited cover on the device shows without the original before it', async () => {
    const device = newDevice('A');
    const first = await bootDevice(drive, device);
    await first.ctx.services.saveBookEdit(ALLOY, {}, image(7, 8, 9));
    const urls: string[] = [];
    const stop = coverUrls.subscribe((m) => m[ALLOY] && urls.push(m[ALLOY]));
    urls.length = 0;
    await bootDevice(drive, device);
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual([7, 8, 9]));
    stop();
    expect(await Promise.all(urls.map(bytesAt))).toEqual(urls.map(() => [7, 8, 9]));
  });

  it('nor does it come back after Reset', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await vi.waitFor(async () => expect(await coverBytes(ALLOY)).toEqual(ORIGINAL));
    const cover = ctx.edits.cover.bind(ctx.edits);
    const held = gate();
    vi.spyOn(ctx.edits, 'cover').mockImplementation(async (name) => {
      const found = await cover(name);
      await held.until;
      return found;
    });
    await ctx.services.saveBookEdit(ALLOY, {}, image(1, 1, 1));
    await ctx.services.saveBookEdit(ALLOY, { cover: null });
    held.open();
    await new Promise((r) => setTimeout(r, 20));
    expect(await coverBytes(ALLOY)).toEqual(ORIGINAL);
  });
});

describe('syncing', () => {
  it('clearing the cache offline keeps an unsent edit and cover, and they are sent later', async () => {
    const device = newDevice('A');
    const { ctx } = await bootDevice(drive, device);
    await primed();
    drive.offline = true;
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } }, image(7, 8, 9));
    await ctx.services.clearCache();
    expect(shown().title).toBe('Tress!');
    await vi.waitFor(async () => expect(await coverBytes(BOOK)).toEqual([7, 8, 9]));

    drive.offline = false;
    await bootDevice(drive, device);
    await vi.waitFor(() => expect(drive.appData(`edits/${BOOK}.json`)?.text).toContain('Tress!'));
    const { cover } = JSON.parse(drive.appData(`edits/${BOOK}.json`)!.text) as { cover: { value: string } };
    expect(atob(drive.appData(`edit-covers/${cover.value}`)!.text)).toBe('\x07\x08\x09');
    expect(shown().title).toBe('Tress!');
    await vi.waitFor(async () => expect(await coverBytes(BOOK)).toEqual([7, 8, 9]));
  });

  it('syncs when back online, when the page is shown again, every 15 minutes, and after a save', async () => {
    const every = vi.spyOn(globalThis, 'setInterval');
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await ctx.syncEdits();
    fromElsewhere(BOOK, { title: { value: 'One' } }, new Date(Date.now() - 3_000));
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(shown().title).toBe('One'));
    fromElsewhere(BOOK, { title: { value: 'Two' } }, new Date(Date.now() - 2_000));
    refocus();
    await vi.waitFor(() => expect(shown().title).toBe('Two'));
    // The first look also ran the overdue refresh; this one is only a look.
    fromElsewhere(BOOK, { title: { value: 'Two and a half' } }, new Date(Date.now() - 1_500));
    refocus();
    await vi.waitFor(() => expect(shown().title).toBe('Two and a half'));
    fromElsewhere(BOOK, { title: { value: 'Refreshed' } }, new Date(Date.now() - 1_000));
    (every.mock.calls.find(([, ms]) => ms === REFRESH_INTERVAL_MS)![0] as () => void)();
    await vi.waitFor(() => expect(shown().title).toBe('Refreshed'));
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Three' } });
    await vi.waitFor(() => expect(drive.appData(`edits/${BOOK}.json`)!.text).toContain('Three'));
  });

  it('does not wait for Drive to start or to save', async () => {
    const list = drive.fetch;
    const held = gate();
    let hold = false;
    Object.defineProperty(drive, 'fetch', {
      value: (async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (hold && (init?.method ?? 'GET') !== 'GET' && String(init?.body).includes('Tress!')) await held.until;
        return list(input, init);
      }) as typeof fetch,
    });
    const { ctx } = await bootDevice(drive, newDevice('A'));
    hold = true;
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    expect(shown().title).toBe('Tress!');
    await ctx.openBook(shown());
    held.open();
    await vi.waitFor(() => expect(drive.appData(`edits/${BOOK}.json`)).not.toBeNull());
  });

  it('signed out: edits show and are kept, and Drive is not asked', async () => {
    const device = newDevice('A');
    await bootDevice(drive, device);
    const { ctx } = await bootDevice(drive, device, { credentials: undefined, tokens: undefined });
    expect(ctx.auth.state()).not.toBe('signed-in');
    const sync = vi.spyOn(ctx.edits, 'sync');
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    await ctx.syncEdits();
    refocus();
    window.dispatchEvent(new Event('online'));
    expect(shown().title).toBe('Tress!');
    expect(sync).not.toHaveBeenCalled();
  });

  it('a save that cannot be stored rejects and changes nothing', async () => {
    const device = newDevice('A');
    const { ctx } = await bootDevice(drive, device);
    const set = device.kv.set.bind(device.kv);
    vi.spyOn(device.kv, 'set').mockImplementation(async (key, v) => {
      if (key.startsWith('bard-edits/')) throw new Error('storage is full');
      return set(key, v);
    });
    await expect(ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } })).rejects.toThrow('storage is full');
    expect(shown().title).toBe(TRESS);
  });
});

describe('a book opened with a guess of its length', () => {
  /** A device that has only the scanned tree: no book was ever read, here or elsewhere. */
  async function treeOnly() {
    const first = await bootDevice(drive, newDevice('first'));
    await primed();
    const read = first.ctx.index.entry(shown())!;
    await first.ctx.services.clearCache();
    drive.offline = true;
    // A store of its own: the first app still saves its index, 5 s after reading.
    freshIndexedDB();
    const device = newDevice('A');
    for (const key of await first.ctx.local.keys('')) await device.kv.set(key, await first.ctx.local.get(key));
    await device.kv.del('library-index');
    return { device, read };
  }

  async function offline() {
    const { device } = await treeOnly();
    const app = await bootDevice(drive, device);
    await primed();
    expect(entryOf(EMPIRE).unread).toBe(true);
    return { ...app, device };
  }

  /** Listens to part 10 and stops 5 ms into it. */
  async function listen({ ctx }: Pick<BootedApp, 'ctx'>): Promise<{ chapters: string }> {
    await ctx.openBook(shown(EMPIRE));
    await ctx.controller.seekBook(entryOf(EMPIRE).chapters[10]!.startMs + 5);
    await ctx.controller.saveNow();
    return { chapters: JSON.stringify(entryOf(EMPIRE).chapters) };
  }

  /** Another device has read every book, and its index is in Drive. Returns its chapters. */
  async function readElsewhere(): Promise<string> {
    const { ctx } = await bootDevice(drive, newDevice('B'));
    await primed();
    await ctx.index.save();
    return JSON.stringify(entryOf(EMPIRE).chapters);
  }

  /** Online after a restart, with the book opened again. */
  async function restart(device: Device): Promise<BootedApp> {
    drive.offline = false;
    const next = await bootDevice(drive, device);
    await primed();
    await vi.waitFor(() => expect(entryOf(EMPIRE).unread).toBeUndefined());
    await next.ctx.openBook(shown(EMPIRE));
    return next;
  }

  /** The index is stored by itself 5 s after its last change. */
  const untilStored = () => new Promise((resolve) => setTimeout(resolve, 5_400));
  const sheetChapters = async ({ ctx }: Pick<BootedApp, 'ctx'>) =>
    JSON.stringify((await ctx.services.bookForEdit(EMPIRE)).chapters?.map((c) => ({ title: c.current, startMs: c.startMs })));

  it('opened before the index had loaded: the same place after a restart', { timeout: 20_000 }, async () => {
    const { device, read } = await treeOnly();
    await device.kv.set('library-index', { schemaVersion: 1, entries: { [BOOK]: read } });
    const slow = gate();
    const load = LibraryIndex.prototype.load;
    const spy = vi.spyOn(LibraryIndex.prototype, 'load').mockImplementation(async function (this: LibraryIndex) {
      await slow.until;
      return load.call(this);
    });
    const app = await bootDevice(drive, device, { awaitNetwork: false });
    const { chapters } = await listen(app);
    slow.open();
    await app.ctx.startupNetwork;
    spy.mockRestore();
    await primed();
    await untilStored();
    const { player } = await restart(device);
    expect(player.loaded).toMatchObject({ partIndex: 10, offsetMs: 5 });
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).not.toBe(chapters); // the real ones
  });

  it('closed right after a jump: the same place after a restart', { timeout: 20_000 }, async () => {
    const app = await offline();
    await untilStored();
    const { chapters } = await listen(app);
    const { player } = await restart(app.device);
    expect(player.loaded).toMatchObject({ partIndex: 10, offsetMs: 5 });
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).not.toBe(chapters); // the real ones
  });

  it("after a restart, with an index in Drive: Drive's counts, so all devices agree", async () => {
    const app = await offline();
    const { chapters } = await listen(app);
    drive.offline = false;
    const theirs = await readElsewhere();
    expect(chapters).not.toBe(theirs);
    await restart(app.device);
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(theirs);
  });

  it("while it is open, Drive's index changes nothing; the next opening uses it", { timeout: 20_000 }, async () => {
    const theirs = await readElsewhere();
    const saved = drive.appData('library-index.json')!.text;
    drive.writeAppData('library-index.json', 'not yet');
    const app = await offline();
    const { chapters } = await listen(app);
    drive.offline = false;
    drive.writeAppData('library-index.json', saved);
    await app.ctx.index.load();
    app.ctx.primeCovers();
    await vi.waitFor(() => expect(Object.values(get(indexEntries)).filter((e) => e.unread)).toHaveLength(1), PRIMED);
    expect(await sheetChapters(app)).toBe(theirs); // names are given to the real ones
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(chapters);
    await app.ctx.controller.seekBook(entryOf(EMPIRE).chapters[7]!.startMs);
    expect(app.player.loaded).toMatchObject({ partIndex: 7, offsetMs: 0 });

    await app.ctx.openBook(shown(EMPIRE));
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(theirs);
    await app.ctx.controller.seekBook(entryOf(EMPIRE).chapters[7]!.startMs);
    expect(app.player.loaded).toMatchObject({ partIndex: 7, offsetMs: 0 });
  });

  it('opening does not wait for the files; behind it they are read, and count from the next opening', async () => {
    const app = await offline();
    const { index } = app.ctx;
    drive.offline = false;
    const slow = gate();
    const ensureRead = index.ensureRead.bind(index);
    vi.spyOn(index, 'ensureRead').mockImplementation(async (book) => {
      await slow.until;
      return ensureRead(book);
    });
    const { chapters } = await listen(app);
    slow.open();
    await vi.waitFor(() => expect(index.entry(shown(EMPIRE))!.unread).toBeUndefined());
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(chapters);
    await app.ctx.openBook(shown(EMPIRE));
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).not.toBe(chapters);
    expect(app.player.loaded).toMatchObject({ partIndex: 10, offsetMs: 5 });
  });

  it('the edit sheet reads it, also when it was listened to; the tile shows it once another book is open', async () => {
    const app = await offline();
    const { chapters } = await listen(app); // it stays the open book
    drive.offline = false;
    const real = await sheetChapters(app);
    expect(real).not.toBe(chapters);
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(chapters);
    await app.ctx.openBook(shown());
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(real);
    expect(await sheetChapters(app)).toBe(real);
    await app.ctx.openBook(shown(EMPIRE));
    expect(app.player.loaded).toMatchObject({ partIndex: 10, offsetMs: 5 });
  });

  it('opened while the edit sheet reads it: what shows and what plays agree', async () => {
    const app = await offline();
    const { index } = app.ctx;
    drive.offline = false;
    const slow = gate();
    const ensureRead = index.ensureRead.bind(index);
    const spy = vi.spyOn(index, 'ensureRead').mockImplementation(async (book) => {
      const read = await ensureRead(book);
      await slow.until;
      return read;
    });
    const sheet = sheetChapters(app);
    await vi.waitFor(() => expect(spy).toHaveBeenCalled());
    await app.ctx.openBook(shown(EMPIRE));
    slow.open();
    await sheet;
    await app.ctx.controller.seekBook(entryOf(EMPIRE).chapters[7]!.startMs);
    expect(app.player.loaded).toMatchObject({ partIndex: 7, offsetMs: 0 });
  });

  it('a guess is read again at the next start, without anyone opening the book', async () => {
    const { device } = await offline();
    await untilStored();
    drive.offline = false;
    const next = await bootDevice(drive, device);
    await vi.waitFor(() => expect(Object.values(next.ctx.index.all()).filter((e) => e.unread)).toHaveLength(0));
    await vi.waitFor(() => expect(entryOf(EMPIRE).unread).toBeUndefined());
  }, 20_000);

  it('never opened: no chapters while offline, the real ones once online', async () => {
    const app = await offline();
    const guess = app.ctx.index.entry(shown(EMPIRE))!;
    expect((await app.ctx.services.bookForEdit(EMPIRE)).chapters).toBeNull();
    expect(app.ctx.index.entry(shown(EMPIRE))).toBe(guess);
    drive.offline = false;
    const real = await sheetChapters(app);
    expect(real).not.toBe(JSON.stringify(guess.chapters));
    expect(JSON.stringify(entryOf(EMPIRE).chapters)).toBe(real);
    expect(app.ctx.index.entry(shown(EMPIRE))!.unread).toBeUndefined();
  });

  it('guesses never reach Drive', async () => {
    const { ctx } = await offline();
    drive.offline = false;
    await ctx.index.save();
    expect(drive.appData('library-index.json')?.text ?? '').not.toContain('"unread":true');
  });

  it.each(['ensure', 'ensureRead'] as const)(
    'Drive hangs (%s): after 15 s the sheet opens without chapters',
    async (step) => {
      const app = await offline();
      const { index, services } = app.ctx;
      drive.offline = false;
      const slow = gate();
      let answered = false;
      const late = <A extends unknown[], T>(real: (...args: A) => Promise<T>) => async (...args: A): Promise<T> => {
        const answer = await real(...args);
        await slow.until;
        answered = true;
        return answer;
      };
      const real = index[step].bind(index);
      const spy = vi.spyOn(index, step).mockImplementation(late(real));
      /** Lets everything run that waits for no timer. */
      const settle = async () => {
        for (let i = 0; i < 50; i++) await new Promise((resolve) => setImmediate(resolve));
      };
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        const opened = vi.fn();
        void services.bookForEdit(EMPIRE).then(opened);
        for (let i = 0; i < 50 && !spy.mock.calls.length; i++) await settle();
        expect(spy).toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(14_900);
        await settle();
        expect(opened).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(200);
        await settle();
        expect(opened).toHaveBeenCalledWith(
          expect.objectContaining({ chapters: null, title: { original: 'Final Empire', current: 'Final Empire' } }),
        );
        slow.open();
        await settle();
        expect(answered).toBe(true);
        expect(entryOf(EMPIRE).unread).toBe(true); // the open sheet and the tile keep what they show
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

describe('bookForEdit', () => {
  it("the title is the one the tile shows, not the metadata's", async () => {
    const book = drive.addFile(ids.root, { name: 'ribbonwood_64k.mp3', id: 'f-tagged', bytes: drive.getFileRecord('f-tww')!.bytes });
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    const raw = ctx.index.entry(shown(book.id))!;
    const both = async (chapter: string) => {
      ctx.books.addEntry({ ...raw, meta: { title: 'Ribbonwood' }, chapters: [{ title: chapter, startMs: 0 }] });
      vi.spyOn(ctx.index, 'ensure').mockResolvedValue(ctx.books.rawEntry(book.id)!);
      const { title, chapters } = await ctx.services.bookForEdit(book.id);
      return { title, chapter: chapters![0]!.current, reset: chapters![0]!.original, shown: entryOf(book.id).chapters[0]!.title };
    };
    expect((await both('Ribbonwood')).title).toEqual({ original: 'ribbonwood_64k', current: 'ribbonwood_64k' });
    await ctx.services.saveBookEdit(book.id, { title: { value: 'New' } });
    const after = { title: { original: 'ribbonwood_64k', current: 'New' }, chapter: 'New', reset: 'New', shown: 'New' };
    expect(await both('Ribbonwood')).toEqual(after);
    expect(await both('ribbonwood_64k')).toEqual(after);
    expect(await both('Prologue')).toMatchObject({ chapter: 'Prologue', shown: 'Prologue' });
  });

  it('a book it reads for the first time shows its chapters at once', async () => {
    const device = newDevice('A');
    const first = await bootDevice(drive, device);
    await first.ctx.services.clearCache();
    drive.offline = true;
    const { ctx } = await bootDevice(drive, device);
    await primed();
    drive.offline = false;
    const { chapters } = await ctx.services.bookForEdit(EMPIRE);
    await ctx.services.saveBookEdit(EMPIRE, { chapters: { [chapters![3]!.key]: { value: 'Fourth' } } });
    expect(entryOf(EMPIRE).unread).toBeUndefined();
    expect(entryOf(EMPIRE).chapters.map((c) => c.startMs)).toEqual(chapters!.map((c) => c.startMs));
    expect(entryOf(EMPIRE).chapters[3]!.title).toBe('Fourth');
  });

  it('gives what is shown and what it was, also after a move that emptied the series', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    const before = await ctx.services.bookForEdit(EMPIRE);
    expect(before).toMatchObject({
      title: { original: 'Final Empire', current: 'Final Empire' },
      author: { original: '', current: '' },
      series: { original: { id: ids.mistborn, title: 'Mistborn' }, current: { id: ids.mistborn, title: 'Mistborn' } },
      seriesIndex: { original: null, current: null },
      coverEdited: false,
    });
    expect(before.chapters).toHaveLength(21);

    await ctx.services.saveBookEdit(EMPIRE, {
      title: { value: 'New' },
      author: { value: 'Someone' },
      series: { value: { id: ids.dcc, title: 'Dungeon Crawler Carl' } },
      seriesIndex: { value: 2.5 },
      chapters: { [before.chapters![1]!.key]: { value: 'Second' } },
    });
    const after = await ctx.services.bookForEdit(EMPIRE);
    expect(after).toMatchObject({
      title: { original: 'Final Empire', current: 'New' },
      author: { original: '', current: 'Someone' },
      series: { original: { id: ids.mistborn, title: 'Mistborn' }, current: { id: ids.dcc, title: 'Dungeon Crawler Carl' } },
      seriesIndex: { original: null, current: 2.5 },
    });
    expect(after.chapters![1]).toEqual({ ...before.chapters![1], original: 'Part 2', current: 'Second' });
    expect(after.chapters![2]).toMatchObject({ original: 'Part 3', current: 'Part 3' });
    expect(get(library).series[ids.mistborn]).toBeUndefined();
    expect(after.seriesOptions.map((o) => o.label)).toContain('Mistborn');
  });

  it('a chapter named like the book follows the title, and is not an edit of its own', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await ctx.services.saveBookEdit(BOOK, { title: { value: 'Tress!' } });
    const { chapters } = await ctx.services.bookForEdit(BOOK);
    expect(chapters).toMatchObject([{ original: 'Tress!', current: 'Tress!' }]);
    await ctx.services.saveBookEdit(BOOK, { chapters: { [chapters![0]!.key]: { value: 'All of it' } } });
    expect((await ctx.services.bookForEdit(BOOK)).chapters).toMatchObject([{ original: 'Tress!', current: 'All of it' }]);
  });

  it('lists nested series after the ones around them', async () => {
    drive.moveFile(ids.era2, ids.mistborn);
    const { ctx } = await bootDevice(drive, newDevice('A'));
    const { seriesOptions } = await ctx.services.bookForEdit(BOOK);
    expect(seriesOptions).toEqual([
      { id: ids.dcc, label: 'Dungeon Crawler Carl', title: 'Dungeon Crawler Carl', topLevel: true },
      { id: ids.mistborn, label: 'Mistborn', title: 'Mistborn', topLevel: true },
      { id: ids.era2, label: 'Mistborn › Mistborn Era 2', title: 'Mistborn Era 2', topLevel: false },
      { id: ids.stormlight, label: 'Stormlight Archive', title: 'Stormlight Archive', topLevel: true },
    ]);
  });

  it('a book never read, offline: no chapters, the rest filled in', async () => {
    const device = newDevice('A');
    const first = await bootDevice(drive, device);
    await first.ctx.services.saveBookEdit('f-dcc-02', { author: { value: 'M. D.' } });
    await first.ctx.services.clearCache();
    await device.kv.del('library-index');
    drive.offline = true;
    const { ctx } = await bootDevice(drive, device);
    await primed(); // the start tried to read them all
    expect(await ctx.services.bookForEdit('f-dcc-02')).toMatchObject({
      title: { original: 'DCC 02 - Ice Planet Clown', current: 'DCC 02 - Ice Planet Clown' },
      author: { original: '', current: 'M. D.' },
      series: { current: { id: ids.dcc } },
      seriesIndex: { original: 2, current: 2 },
      chapters: null,
    });
    drive.offline = false;
    expect((await ctx.services.bookForEdit('f-dcc-02')).chapters).toHaveLength(1);
  });

  it.each([false, true])('lengths guessed by an older Bard: no "Part N" to name (book open: %s)', async (open) => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await primed();
    const book = get(library).books[EMPIRE]!;
    const real = ctx.index.entry(book)!;
    const old: IndexEntry = {
      ...real,
      durationEstimated: true, // and not marked `unread`, as that is newer
      parts: real.parts.map((p) => ({ ...p, durationMs: 777_000 })),
      chapters: real.parts.map((_, i) => ({ title: `Part ${i + 1}`, startMs: i * 777_000 })),
    };
    (ctx.index as unknown as { entries: Record<string, IndexEntry> }).entries[EMPIRE] = old;
    ctx.books.addEntry(old);
    if (open) {
      await ctx.openBook(book);
      await vi.waitFor(() => expect(ctx.index.entry(book)!.durationEstimated).toBeUndefined());
    } else {
      drive.offline = true;
    }
    const { chapters } = await ctx.services.bookForEdit(EMPIRE);
    expect(chapters?.map((c) => c.startMs) ?? null).toEqual(open ? real.chapters.map((c) => c.startMs) : null);
  });

  it('rejects for a book that is not in the library', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await expect(ctx.services.bookForEdit('gone')).rejects.toThrow(/not in the library/);
  });
});
