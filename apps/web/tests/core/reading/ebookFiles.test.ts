import { beforeEach, describe, expect, it } from 'vitest';
import { DriveApiError } from '../../../src/core/drive/driveClient';
import { BadZipError } from '../../../src/core/epub/zip';
import type { RangeReader } from '../../../src/core/media/rangeReader';
import { dropEbook, dropUnpinned, EBOOK_PIN_PREFIX, NoRoomError, NotOnDeviceError, openEbookFiles, sizeOfTexts } from '../../../src/core/reading/ebookFiles';
import { makeEpub, makeZip } from '../../../src/dev/makeEpub';
import { Kv } from '../../fakes/kv';

let local: Kv;
let reads: number;
let online: boolean;
const never = new AbortController().signal;

const readerOf = (data: Uint8Array) => async (): Promise<RangeReader> => ({
  size: data.length,
  read: async (at, length) => {
    if (!online) throw new TypeError('Failed to fetch');
    reads++;
    return data.slice(at, at + length);
  },
});
const open = (data: Uint8Array, key = 'v1', id = 'b1', now?: () => number) => openEbookFiles({ local, reader: readerOf(data), now }, { id, key });
const book = (text = 'one'): Promise<Uint8Array> =>
  makeEpub({
    title: 'T',
    chapters: [{ title: 'A', body: `<p>${text}</p>` }, { title: 'B', path: 'zwei ä.xhtml', body: '<p>two</p>' }],
    files: { 'map.png': new Uint8Array([1, 2, 3]), 'f.woff2': new Uint8Array([4]), 'sound.mp3': new Uint8Array(9) },
  });

beforeEach(() => {
  local = new Kv();
  reads = 0;
  online = true;
});

describe('the files of an ebook', () => {
  it('come from this device once they were kept', async () => {
    const files = await open(await book());
    await files.keep(never);
    online = false;
    const again = await open(await book());
    expect(await again.text('OEBPS/ch1.xhtml')).toContain('<p>one</p>');
    expect(await again.text('OEBPS/zwei%20%C3%A4.xhtml')).toContain('two');
    expect(new Uint8Array(await (await again.blob('OEBPS/map.png', 'image/png')).arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    expect(again.has('OEBPS/map.png')).toBe(true);
    expect(again.has('OEBPS/none.png')).toBe(false);
    expect(again.size('OEBPS/map.png')).toBe(3);
  });

  it('keep what was looked at, and never sound', async () => {
    const files = await open(await book());
    await files.text('OEBPS/ch1.xhtml');
    await files.blob('OEBPS/sound.mp3');
    online = false;
    expect(await files.text('OEBPS/ch1.xhtml')).toContain('one');
    await expect(files.blob('OEBPS/map.png')).rejects.toBeInstanceOf(NotOnDeviceError);
    await expect(files.blob('OEBPS/sound.mp3')).rejects.toBeInstanceOf(NotOnDeviceError);
    // The connection comes back: no need to open it again.
    online = true;
    await expect(files.blob('OEBPS/map.png')).resolves.toBeInstanceOf(Blob);
  });

  it('say what is wrong with a book that never opened', async () => {
    online = false;
    await expect(open(await book())).rejects.toBeInstanceOf(NotOnDeviceError);
    online = true;
    await expect(open(new Uint8Array(500))).rejects.toBeInstanceOf(BadZipError);
    const gone = openEbookFiles({ local, reader: () => Promise.reject(new DriveApiError(404, 'gone')) }, { id: 'x', key: 'k' });
    await expect(gone).rejects.toMatchObject({ status: 404 });
    expect(local.map.size).toBe(0);
  });

  it('follow a newer edition, and never mix it with the old one', async () => {
    const first = await open(await book('old'));
    await first.keep(never);
    await first.rememberChapters([{ path: 'OEBPS/ch1.xhtml', units: 3 }]);
    // Without a connection the old one stays readable, and only that.
    online = false;
    const offline = await open(await book('new'), 'v2');
    expect(await offline.text('OEBPS/ch1.xhtml')).toContain('old');
    online = true;
    await expect(offline.blob('OEBPS/sound.mp3')).rejects.toBeInstanceOf(NotOnDeviceError);
    const now = await open(await book('new'), 'v2');
    expect(now.chapters).toBeUndefined();
    expect(await now.text('OEBPS/ch1.xhtml')).toContain('new');
  });

  it('remember how long the chapters are', async () => {
    await (await open(await book())).rememberChapters([{ path: 'a', units: 7 }]);
    expect((await open(await book())).chapters).toEqual([{ path: 'a', units: 7 }]);
  });

  it('keep the ten books opened last', async () => {
    const data = await book();
    let clock = 0;
    for (let i = 1; i <= 10; i++) await (await open(data, 'v', `b${i}`, () => ++clock)).keep(never);
    await open(data, 'v', 'b1', () => ++clock);
    await open(data, 'v', 'b11', () => ++clock);
    expect((await local.keys('ebook/b2/')).length).toBe(0);
    expect((await local.keys('ebook/b1/')).length).toBeGreaterThan(3);
    await dropEbook(local, 'b1');
    expect((await local.keys('ebook/b1/')).length).toBe(0);
    expect((await local.keys('ebook/b11/')).length).toBe(1);
  });

  it('go on when the device is full', async () => {
    local.room = 900;
    const files = await open(await book());
    await files.keep(never);
    expect(await files.text('OEBPS/zwei ä.xhtml')).toContain('two');
    expect(await (await files.blob('OEBPS/map.png')).arrayBuffer()).toHaveProperty('byteLength', 3);
  });

  it('say when the connection went while they were kept, and go on later', async () => {
    const files = await open(await book());
    online = false;
    await expect(files.keep(never)).rejects.toBeInstanceOf(NotOnDeviceError);
    online = true;
    await files.keep(never);
    expect((await local.keys('ebook/b1/f/')).length).toBeGreaterThan(4);
  });

  it('stop being kept when the book is closed', async () => {
    const stop = new AbortController();
    const files = await open(await book());
    stop.abort();
    await files.keep(stop.signal);
    expect(await local.keys('ebook/b1/f/')).toEqual([]);
  });

  describe('that the listener wants to keep', () => {
    const pin = (id: string) => local.set(EBOOK_PIN_PREFIX + id, { v: 1, narration: false });
    const idsHere = async () => (await local.keys('ebook/')).filter((k) => k.endsWith('/list')).map((k) => k.split('/')[1]);

    it('are all kept, and say how much they are; that can also be asked before', async () => {
      const data = await book();
      const size = await sizeOfTexts({ local, reader: readerOf(data) }, { id: 'b1', key: 'v1' });
      expect(local.map.size).toBe(0);
      const files = await open(data);
      const told: Array<[number, number]> = [];
      expect(await files.keepAll(never, (done, total) => told.push([done, total]))).toBe(size);
      expect(told.at(-1)).toEqual([size, size]);
      const kept = await local.keys('ebook/b1/f/');
      expect(kept).toContain('ebook/b1/f/OEBPS/map.png');
      expect(kept).not.toContain('ebook/b1/f/OEBPS/sound.mp3');
      online = false;
      expect(await sizeOfTexts({ local, reader: readerOf(data) }, { id: 'b1', key: 'v1' })).toBe(size);
    });

    it('say when there is no room, no connection, or no wish any more', async () => {
      const files = await open(await book());
      const stop = new AbortController();
      stop.abort();
      await expect(files.keepAll(stop.signal)).rejects.toMatchObject({ name: 'AbortError' });
      online = false;
      await expect(files.keepAll(never)).rejects.toBeInstanceOf(NotOnDeviceError);
      online = true;
      local.room = 900;
      await expect(files.keepAll(never)).rejects.toBeInstanceOf(NoRoomError);
      local.room = Infinity;
      await expect(files.keepAll(never)).resolves.toBeGreaterThan(0);
    });

    it('do not count among the last ten, and stay when the cache is cleared', async () => {
      await pin('old');
      await open(await book(), 'v1', 'old', () => 1);
      for (let i = 0; i < 11; i++) await open(await book(), 'v1', `n${i}`, () => 10 + i);
      expect((await idsHere()).sort()).toEqual(['old', ...Array.from({ length: 10 }, (_, i) => `n${i + 1}`)].sort());
      await dropUnpinned(local);
      expect(await idsHere()).toEqual(['old']);
    });
  });

  it('read a chapter in the encoding it names', async () => {
    const latin = '<?xml version="1.0" encoding="ISO-8859-1"?><html><body>\u00e9</body></html>';
    const utf16 = '\ufeff<html><body>\u00e9</body></html>';
    const files = await open(await makeZip({
      'a.xhtml': Uint8Array.from(latin, (c) => c.charCodeAt(0)),
      'b.xhtml': new Uint8Array(Uint16Array.from(utf16, (c) => c.charCodeAt(0)).buffer),
      'c.xhtml': '<?xml version="1.0" encoding="nonsense"?><html><body>\u00e9</body></html>',
    }));
    for (const name of ['a.xhtml', 'b.xhtml', 'c.xhtml']) expect(await files.text(name)).toContain('<body>\u00e9<');
  });
});
