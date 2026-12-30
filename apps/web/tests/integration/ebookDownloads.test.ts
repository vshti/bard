// @vitest-environment jsdom
/** Plan 4.5 Task 6: ebooks kept on the device, in the real app: on the web as text, on the phone with the narration too. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeEpub, smilOf } from '../../src/dev/makeEpub';
import { chosenBooks, EVERYTHING, LIBRARY_ORDER } from '../../src/ui/libraryChoice';
import { downloadStates, downloadedIds, indexEntries, library, progressByBook } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { Phone, rest, wait } from './androidPhone';
import { bootDevice, newDevice } from './devices';
import { FakeDrive } from './fakeDrive';
import { freshIndexedDB } from './harness';

const TIDE = 'e-tide';
const SOUND = 4000;
const tide = (word = 'First') =>
  makeEpub({
    title: 'Tide',
    narrationMs: 3000,
    chapters: [{ path: 'one.xhtml', title: 'One', body: `<p id="s1">${word} words.</p><p id="s2">More words.</p>`, smil: smilOf('one.xhtml', 'a.mp3', [['s1', 0, 1], ['s2', 1, 3]]) }],
    files: { 'a.mp3': new Uint8Array(SOUND).fill(7), 'map.png': new Uint8Array(300) },
  });

let drive: FakeDrive;
const replace = async (word: string): Promise<void> => {
  const bytes = await tide(word);
  Object.assign(drive.getFileRecord(TIDE)!, { bytes, size: String(bytes.length) });
  drive.renameFile(TIDE, 'tide.epub'); // puts it in the changes
};
beforeEach(async () => {
  freshIndexedDB();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  drive.addFile(ids.root, { id: TIDE, name: 'tide.epub', mimeType: 'application/epub+zip', bytes: await tide() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const state = () => get(downloadStates)[TIDE];
const book = () => get(library).books[TIDE]!;

describe('on the web', () => {
  const known = () => vi.waitFor(() => expect(get(indexEntries)[TIDE]?.ebook?.narrated).toBe(true));

  it('its text is kept, counts as downloaded, and is there without a connection, also after a clean-up', async () => {
    const device = newDevice('A');
    const { ctx } = await bootDevice(drive, device);
    await known();
    const size = await ctx.reading.sizeOf(TIDE);
    expect(size).toBeLessThan(SOUND);
    await ctx.downloads.download(book(), { narration: true }); // the web has no way to
    await vi.waitFor(() => expect(state()).toEqual({ state: 'done', bytes: size, textOnly: true }));
    expect(chosenBooks({ tags: {}, library: get(library), index: get(indexEntries), progress: get(progressByBook), downloaded: get(downloadedIds) }, { ...EVERYTHING, downloaded: true }, '', LIBRARY_ORDER).map((b) => b.id)).toEqual([TIDE]);
    expect((await ctx.downloads.usage()).perBook).toEqual({ [TIDE]: size });
    await ctx.services.clearCache();
    drive.offline = true;
    const again = await bootDevice(drive, device);
    await vi.waitFor(() => expect(get(downloadedIds).has(TIDE)).toBe(true));
    const opened = await again.ctx.reading.open(TIDE, async () => {});
    expect(await opened.files.text('OEBPS/one.xhtml')).toContain('First words');
    // On the page just now: it can still be read.
    await again.ctx.downloads.remove(TIDE);
    expect(await opened.files.text('OEBPS/one.xhtml')).toContain('First words');
    expect([state(), get(downloadedIds).size]).toEqual([{ state: 'none' }, 0]);
    opened.close();
  });

  it('the page that is open keeps its version when Drive has another, which comes when it closes', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await known();
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    const opened = await ctx.reading.open(TIDE, async () => {});
    await vi.waitFor(() => expect(get(opened.chapters).counted).toBe(true));
    await replace('Other');
    await ctx.refreshLibrary();
    await new Promise((r) => setTimeout(r, 100));
    expect(await opened.files.text('OEBPS/one.xhtml')).toContain('First words');
    expect(state()).toMatchObject({ state: 'done' });
    opened.close();
    expect(state()).toMatchObject({ state: 'downloading' });
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    drive.offline = true;
    const again = await ctx.reading.open(TIDE, async () => {});
    expect(await again.files.text('OEBPS/one.xhtml')).toContain('Other words');
    again.close();
  });

  it('nor does it change under the page when the connection comes back', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await known();
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    await replace('Other');
    const stop = ctx.downloads.subscribe((_, s) => {
      if (s.state === 'downloading') drive.offline = true;
    });
    await ctx.refreshLibrary();
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'downloading', waits: 'connection' }));
    stop();
    const opened = await ctx.reading.open(TIDE, async () => {});
    await vi.waitFor(() => expect(get(opened.chapters).counted).toBe(true));
    drive.offline = false;
    window.dispatchEvent(new Event('online'));
    await new Promise((r) => setTimeout(r, 200));
    expect(await opened.files.text('OEBPS/one.xhtml')).toContain('First words');
    opened.close();
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    drive.offline = true;
    const again = await ctx.reading.open(TIDE, async () => {});
    expect(await again.files.text('OEBPS/one.xhtml')).toContain('Other words');
    again.close();
  });

  it('Cancel while a newer version replaces it: it is not kept any more', async () => {
    const device = newDevice('A');
    const { ctx } = await bootDevice(drive, device);
    await known();
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    await replace('Other');
    const stop = ctx.downloads.subscribe((_, s) => {
      if (s.state !== 'downloading' || s.bytesDone === 0) return;
      stop();
      ctx.downloads.cancel(TIDE);
    });
    await ctx.refreshLibrary();
    await vi.waitFor(() => expect(state()).toEqual({ state: 'none' }));
    expect(await device.kv.keys('ebook-pin/')).toEqual([]);
  });

  it('without a connection it waits, and goes on with the next', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await known();
    drive.offline = true;
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'downloading', waits: 'connection' }));
    drive.offline = false;
    ctx.reading.online();
    ctx.downloads.online!();
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done', textOnly: true }));
  });

  it('cancelled or removed, nothing is left of it', async () => {
    const device = newDevice('A');
    const { ctx } = await bootDevice(drive, device);
    await known();
    drive.offline = true;
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ waits: 'connection' }));
    ctx.downloads.cancel(TIDE);
    expect(state()).toEqual({ state: 'none' });
    drive.offline = false;
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    await ctx.downloads.remove(TIDE);
    expect([...(await device.kv.keys('ebook/')), ...(await device.kv.keys('ebook-pin/'))]).toEqual([]);
  });

  it('is loaded anew when Drive has another file', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await known();
    await ctx.downloads.download(book());
    await vi.waitFor(() => expect(state()).toMatchObject({ state: 'done' }));
    await replace('Other');
    await ctx.refreshLibrary();
    await vi.waitFor(async () => {
      expect(state()).toMatchObject({ state: 'done' });
      drive.offline = true;
      try {
        const opened = await ctx.reading.open(TIDE, async () => {});
        expect(await opened.files.text('OEBPS/one.xhtml')).toContain('Other words');
        opened.close();
      } finally {
        drive.offline = false;
      }
    });
  });
});

describe('on the phone', () => {
  let phone: Phone;
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    phone = new Phone(drive);
    await phone.boot();
    await wait(1000);
  });
  afterEach(() => {
    phone.kill();
    vi.useRealTimers();
  });
  const size = () => phone.ctx.reading.sizeOf(TIDE);
  const download = async (narration?: boolean): Promise<void> => {
    await phone.ctx.downloads.download(book(), narration === undefined ? undefined : { narration });
    await wait(1000);
  };

  it('text only asks nothing of the native part; the narration can come later, and leave alone', async () => {
    await download(false);
    expect(state()).toEqual({ state: 'done', bytes: await size(), textOnly: true });
    expect(phone.account.loading.size).toBe(0);
    await download(true);
    const all = book().epub!.size;
    expect(phone.account.loading.get(TIDE)).toMatchObject({ files: [TIDE], total: all });
    expect(state()).toEqual({ state: 'downloading', bytesDone: await size(), bytesTotal: all + (await size()) });
    expect(get(downloadedIds).has(TIDE)).toBe(true);
    phone.ctx.downloads.cancel(TIDE);
    await rest();
    expect(state()).toMatchObject({ state: 'done', textOnly: true });
    expect(phone.account.loading.size).toBe(0);
    await download(true);
    phone.page.downloadEnds(TIDE);
    await rest();
    expect(state()).toEqual({ state: 'done', bytes: all + (await size()) });
    await phone.ctx.downloads.remove(TIDE);
    await rest();
    expect([state()!.state, phone.account.whole.size, (await phone.kv.keys('ebook/')).length]).toEqual(['none', 0, 0]);
  });

  it('kept whole, it can be read and heard without a connection', async () => {
    await download(true);
    phone.page.downloadEnds(TIDE);
    await rest();
    phone.kill();
    drive.offline = true;
    await phone.boot();
    await wait(1000);
    expect(state()).toMatchObject({ state: 'done' });
    expect(state()).not.toHaveProperty('textOnly');
    const narration = await phone.ctx.reading.narrationOf(TIDE);
    expect(narration.table.audio).toHaveLength(1);
  });

  it('Bard closed halfway goes on with the text at the next start, and says why the sound failed', async () => {
    drive.offline = true;
    await download(true);
    expect(state()).toMatchObject({ state: 'downloading' });
    phone.kill();
    drive.offline = false;
    await phone.boot();
    await wait(1000);
    expect(state()).toMatchObject({ state: 'downloading', bytesDone: await size() });
    phone.page.downloadFails(TIDE, 'full');
    await rest();
    expect(state()).toMatchObject({ state: 'error', why: 'full' });
    await download(); // Retry
    expect(phone.account.loading.get(TIDE)).toMatchObject({ state: 'downloading' });
    phone.page.downloadGoes(TIDE, 5, 'wifi');
    await rest();
    expect(state()).toMatchObject({ waits: 'wifi' });
  });

  it('the text comes back when only the phone still has the book', async () => {
    await download(true);
    phone.page.downloadEnds(TIDE);
    await rest();
    phone.kill();
    for (const prefix of ['ebook/', 'ebook-pin/']) for (const key of await phone.kv.keys(prefix)) await phone.kv.del(key);
    await phone.boot();
    await wait(1000);
    expect(state()).toEqual({ state: 'done', bytes: book().epub!.size + (await size()) });
  });
});
