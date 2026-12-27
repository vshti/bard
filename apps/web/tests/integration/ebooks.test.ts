// @vitest-environment jsdom
/** Plan 4.1 Task 4: ebooks in the real app: read by the start, and never given a place, a download or a hand-over. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEpub } from '../../src/dev/makeEpub';
import { coverUrls, downloadedIds, indexEntries, library, progressByBook } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { Phone, rest, wait } from './androidPhone';
import { BOOK, bootDevice, newDevice, openPlain } from './devices';
import { FakeDrive } from './fakeDrive';
import { freshIndexedDB } from './harness';

const EBOOK = 'e-emma';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const epub = (title: string) => makeEpub({ title, author: 'Jane Austen', cover: { mime: 'image/png', bytes: PNG } });

let drive: FakeDrive;
beforeEach(async () => {
  freshIndexedDB();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  drive.addFile(ids.root, { id: EBOOK, name: 'emma_v2.epub', mimeType: 'application/epub+zip', bytes: await epub('Emma') });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** The files in Drive that hold places. */
const places = (): string[] => [...drive['files'].values()].filter((f) => f.name.startsWith('progress/')).map((f) => f.name);

it('the start reads its names and cover', async () => {
  await bootDevice(drive, newDevice('A'));
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
  expect(get(indexEntries)[EBOOK]).toMatchObject({ meta: { title: 'Emma', author: 'Jane Austen' }, ebook: { narrated: false }, parts: [] });
  expect(drive.appData(`covers/${EBOOK}.png`)).not.toBeNull();
});

it('read without a connection first, it gets title and cover with the next start', async () => {
  const device = newDevice('A');
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
  // As if only the list of books had come before the connection went.
  for (const key of ['library-index', `cover/${EBOOK}`]) await device.kv.del(key);
  drive.offline = true;
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'emma_v2' } }));
  expect(get(indexEntries)[EBOOK]!.ebook).toEqual({ narrated: false });
  drive.offline = false;
  await bootDevice(drive, device);
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]!.meta.title).toBe('Emma'));
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
});

it('names found while the cover still fails show at once', async () => {
  const image = new Uint8Array(1024 * 1024);
  image.set(PNG);
  const bytes = await makeEpub({ title: 'Emma', pad: 1024 * 1024, cover: { mime: 'image/png', bytes: image } });
  Object.assign(drive.getFileRecord(EBOOK)!, { bytes, size: String(bytes.length) });
  const real = drive.fetch;
  let coverFails = true;
  let all = true;
  const fetch: typeof real = async (input, init) => {
    const range = new Headers(init?.headers).get('Range');
    if (String(input).includes(EBOOK) && (all || (coverFails && range?.startsWith('bytes=1572864-')))) throw new TypeError('Failed to fetch');
    return real(input, init);
  };
  Object.defineProperty(drive, 'fetch', { value: fetch });
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'emma_v2' } }));
  all = false;
  ctx.primeCovers();
  await vi.waitFor(() => expect(get(indexEntries)[EBOOK]).toMatchObject({ unread: true, meta: { title: 'Emma' } }));
  coverFails = false;
  ctx.primeCovers();
  await vi.waitFor(() => expect(get(coverUrls)[EBOOK]).toBeTruthy());
});

it("a shortcut to an EPUB, found by a refresh, has its target's size, and its entry is shared", async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  const type = 'application/epub+zip';
  drive.addFile('f-elsewhere', { id: 'e-target', name: 'Persuasion.epub', mimeType: type, bytes: await epub('Persuasion') });
  const shortcut = drive.addFile(ids.root, { id: 'e-shortcut', name: 'new', mimeType: 'application/vnd.google-apps.shortcut' });
  Object.assign(shortcut, { size: '', shortcutDetails: { targetId: 'e-target', targetMimeType: type } });
  drive.renameFile('e-shortcut', 'Persuasion.epub'); // puts it in the changes
  expect(await ctx.refreshLibrary()).toBe(true);
  const target = drive.getFileRecord('e-target')!;
  expect(get(library).books['e-target']!.epub).toMatchObject({ size: target.bytes!.length, modifiedTime: target.modifiedTime });
  await vi.waitFor(() => expect(get(indexEntries)['e-target']).toMatchObject({ meta: { title: 'Persuasion' }, ebook: { narrated: false } }));
  expect(get(indexEntries)['e-target']!.ebook!.locked).toBeUndefined();
  await ctx.index.ensure(ctx.books.rawBook(EBOOK)!);
  await ctx.index.save();
  const { entries } = JSON.parse(drive.appData('library-index.json')!.text) as { entries: object };
  expect(entries).toHaveProperty(EBOOK);
  expect(entries).toHaveProperty('e-target');
});

describe('no place is ever written for it', () => {
  it('not by listening to another book, nor by marking it finished', async () => {
    const app = await bootDevice(drive, newDevice('A'));
    await openPlain(app);
    await app.ctx.controller.seekBook(1000);
    await app.ctx.controller.saveNow();
    for (const finished of [true, false]) await app.ctx.services.markFinished(EBOOK, finished);
    await app.ctx.sync.flush();
    expect(places()).toEqual([`progress/${BOOK}.json`]);
    expect((await app.ctx.local.keys('progress/')).filter((k) => k.includes(EBOOK))).toEqual([]);
    expect(get(progressByBook)[EBOOK]).toBeUndefined();
    expect([...get(downloadedIds)]).toEqual([]);
  });

  it('nor on the phone, whose player never hears of it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    const phone = new Phone(drive);
    try {
      await phone.boot();
      expect(get(library).books[EBOOK]).toBeDefined();
      await phone.ctx.services.markFinished(EBOOK, true);
      await phone.open();
      await phone.toggle();
      phone.player.reach(600_000);
      await rest();
      await phone.leave();
      await wait(16_000);
      await phone.comeBack();
      await rest();
      expect(phone.native.handoffs.length).toBeGreaterThan(0);
      expect(JSON.stringify([phone.native.handoffs, phone.native.calls, phone.native.written])).not.toContain(EBOOK);
      expect(places()).toEqual([`progress/${BOOK}.json`]);
      expect([...get(downloadedIds)]).toEqual([]);
    } finally {
      phone.kill();
      vi.useRealTimers();
    }
  });
});

it('the edit sheet knows an ebook, which has no chapters', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  expect(await ctx.services.bookForEdit(EBOOK)).toMatchObject({ ebook: true, chapters: [], onlyChapter: null, author: { original: 'Jane Austen' } });
  expect((await ctx.services.bookForEdit(BOOK)).ebook).toBe(false);
});
