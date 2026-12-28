/** Plan 4.4: dictionaries from Drive on this device, and what is asked at Wiktionary. */
import { get } from 'svelte/store';
import { gzipSync } from 'node:zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createDictionary, KeepError, type Dictionary } from '../../src/app/dictionary';
import { DriveClient } from '../../src/core/drive/driveClient';
import { FakeDrive } from '../../src/dev/fakeDrive';
import { addDemoFolders } from '../../src/dev/demoLibrary';
import { Kv } from '../fakes/kv';

let drive: FakeDrive;
let local: Kv;
let webFetch: ReturnType<typeof vi.fn>;
const make = (): Dictionary =>
  createDictionary({ local, webFetch: webFetch as unknown as typeof fetch, drive: clientOf() });
const clientOf = (): DriveClient => new DriveClient({ getToken: async () => 'demo-token' }, drive.fetch);
const go = new AbortController().signal;

beforeEach(async () => {
  drive = new FakeDrive();
  local = new Kv();
  webFetch = vi.fn(async () => new Response('{}', { status: 404 }));
  await addDemoFolders(drive, new Uint8Array(10));
});
const own = async (d: Dictionary, word: string): Promise<string[]> => (await d.lookUp(word, 'en', go).own).map((e) => e.meanings[0]!.texts[0]!.text);

describe('dictionaries from Drive', () => {
  it('are found in folders below, kept, used by forms of a word, and removed', async () => {
    const d = make();
    const found = await d.findInDrive();
    expect(found.map((f) => f.name)).toEqual(['harbour']);
    const shares: number[] = [];
    await d.keep(found[0]!, go, (s) => shares.push(s));
    expect(shares.at(-1)).toBe(1);
    expect(get(d.kept)).toMatchObject([{ name: 'Harbour words', words: 3 }]);
    expect(await own(d, 'Ferries')).toEqual(['A boat that carries people and goods across water, to and fro.']);
    expect(await own(d, 'nothing')).toEqual([]);

    const later = make();
    expect(await own(later, 'bell')).toHaveLength(1);
    await later.drop(found[0]!.id);
    expect(get(later.kept)).toEqual([]);
    expect(await own(later, 'bell')).toEqual([]);
    expect((await local.keys('dictionary/')).length).toBe(0);
  });

  it('packed ones are unpacked, also in several pieces, as dictzip makes them', async () => {
    const folder = drive.addFolder('root', 'Dictionaries').id;
    const add = (name: string, bytes: Uint8Array): unknown => drive.addFile(folder, { name, mimeType: 'application/octet-stream', bytes });
    const utf = new TextEncoder();
    add('Big.ifo', utf.encode("StarDict's dict ifo file\nbookname=Big\nwordcount=1\nsametypesequence=m\n"));
    add('Big.idx.gz', gzipSync(new Uint8Array([...utf.encode('salt'), 0, 0, 0, 0, 0, 0, 0, 0, 9])));
    add('Big.dict.dz', gzipSync(utf.encode('white sea')));
    add('Alone.ifo', utf.encode('x'));
    const d = make();
    const found = await d.findInDrive();
    expect(found.map((f) => f.name)).toEqual(['Big', 'harbour']);
    await d.keep(found[0]!, go, () => {});
    expect(await own(d, 'salt')).toEqual(['white sea']);
  });

  it('what fails leaves nothing behind', async () => {
    const d = make();
    const [f] = await d.findInDrive();
    const why = (p: Promise<void>): Promise<unknown> => p.then(() => 'kept', (e) => (e instanceof KeepError ? e.why : 'other'));
    expect(await why(d.keep({ ...f!, bytes: 400 * 1024 * 1024 }, go, () => {}))).toBe('large');
    const set = local.set.bind(local);
    local.set = async (k, v) => (k.endsWith('/texts') ? Promise.reject(new Error('full')) : set(k, v));
    expect(await why(d.keep(f!, go, () => {}))).toBe('full');
    local.set = set;
    expect((await local.keys('')).filter((k) => k.startsWith('dictionar'))).toEqual([]);
    const stop = new AbortController();
    const stopped = d.keep(f!, stop.signal, () => stop.abort());
    await expect(stopped).rejects.toThrow();
    expect(get(d.kept)).toEqual([]);
    expect((await local.keys('')).filter((k) => k.startsWith('dictionar'))).toEqual([]);
  });

  it('a list that is damaged is empty', async () => {
    await local.set('dictionaries', [{ id: 3 }, null, 'x']);
    const d = make();
    await d.load();
    expect(get(d.kept)).toEqual([]);
  });
});

describe('online', () => {
  it('asks for this one word only, and nothing when it is turned off, also at the next start', async () => {
    const d = make();
    expect(await d.lookUp('harbour', 'en', go).online).toEqual([]);
    expect(webFetch.mock.calls.length).toBeGreaterThan(0);
    for (const [url] of webFetch.mock.calls) expect(String(url)).toMatch(/^https:\/\/en\.(wiktionary|wikipedia)\.org\/.*harbour/);
    webFetch.mockClear();
    await d.setOnline(false);
    for (const one of [d, make()]) {
      const asked = one.lookUp('harbour', 'en', go);
      expect(await asked.online).toBeNull();
      expect(await asked.article).toBeNull();
    }
    expect(webFetch).not.toHaveBeenCalled();
  });
  it('while this device cannot say that it is turned off, nothing is asked and nothing is written over', async () => {
    const before = make();
    const [found] = await before.findInDrive();
    await before.keep(found!, go, () => {});
    await before.setOnline(false);
    const d = make();
    const real = local.get.bind(local);
    local.get = (async () => { throw new Error('busy'); }) as typeof local.get;
    await expect(d.lookUp('ferry', 'en', go).online).rejects.toThrow();
    await expect(d.keep(found!, go, () => {})).rejects.toBeInstanceOf(KeepError);
    await expect(d.drop(found!.id)).rejects.toThrow();
    expect(webFetch).not.toHaveBeenCalled();
    local.get = real;
    expect(await d.lookUp('ferry', 'en', go).online).toBeNull();
    expect(await own(d, 'ferry')).toHaveLength(1);
  });

  it('no answer is not the same as no such word, and brings no unhandled error', async () => {
    webFetch.mockRejectedValue(new TypeError('offline'));
    const asked = make().lookUp('harbour', 'en', go);
    await expect(asked.online).rejects.toThrow();
    expect(await asked.article).toBeNull();
    expect(await asked.own).toEqual([]);
  });
});
