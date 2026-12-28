/** Plan 4.3.1: the reader's own font files, here and in Drive's app data. */
import { get } from 'svelte/store';
import { describe, expect, it } from 'vitest';
import { createOwnFonts, type OwnFonts } from '../../src/app/ownFonts';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import { font } from '../fakes/fonts';
import { Kv } from '../fakes/kv';

class Remote implements AppDataStore {
  readonly files = new Map<string, string>();
  online = true;
  private check(): void {
    if (!this.online) throw new TypeError('offline');
  }
  async get(name: string) {
    this.check();
    const text = this.files.get(name);
    return text === undefined ? null : { text, version: '1' };
  }
  async put(name: string, text: string) {
    this.check();
    this.files.set(name, text);
    return { version: '1' };
  }
  async del(name: string) {
    this.check();
    this.files.delete(name);
  }
  async list(prefix: string) {
    this.check();
    return [...this.files.keys()].filter((n) => n.startsWith(prefix)).map((name) => ({ name, version: '1' }));
  }
}

const file = (family: string, name = 'f.ttf', weight = 400): File => new File([font({ names: [[3, 0x409, 1, family]], weight })], name);
const device = (remote: Remote, more: { draws?: (source: string) => boolean; local?: Kv } = {}) => {
  const local = more.local ?? new Kv();
  const urls = new Set<string>();
  let n = 0;
  const fonts = createOwnFonts({
    local, remote, mayAsk: () => true,
    loads: async (s) => more.draws?.(s) ?? true,
    urls: { createObjectURL: () => { const url = `blob:${++n}`; urls.add(url); return url; }, revokeObjectURL: (u) => void urls.delete(u) },
  });
  return { local, fonts, urls };
};
const names = (fonts: OwnFonts): string[] => get(fonts.families).map((f) => `${f.id} ${f.faces.length}`);

describe('own fonts', () => {
  it('files of one family stand together, Bookerly under its own name in the list', async () => {
    const { fonts } = device(new Remote());
    const { added, refused } = await fonts.add([file('Bookerly'), file('Bookerly', 'b.ttf', 700), file('Garamond')]);
    expect(refused).toEqual([]);
    expect(added.map((f) => f.name)).toEqual(['Bookerly', 'Garamond']);
    expect(names(fonts)).toEqual(['bookerly 2', 'own-garamond 1']);
    expect(get(fonts.families)[0]!.faces.map((f) => f.weight)).toEqual([400, 700]);
  });

  it('the same file twice is one', async () => {
    const { fonts } = device(new Remote());
    await fonts.add([file('Garamond')]);
    const { added } = await fonts.add([file('Garamond'), file('Garamond')]);
    expect(added.map((f) => f.id)).toEqual(['own-garamond']);
    expect(names(fonts)).toEqual(['own-garamond 1']);
  });

  it('says why a file is not taken, and takes the others', async () => {
    const { fonts, urls } = device(new Remote(), { draws: (s) => s !== 'url("blob:1")' });
    const { added, refused } = await fonts.add([file('Broken'), new File(['x'.repeat(500)], 'note.txt'), new File([new Uint8Array(4 * 1024 * 1024)], 'big.ttf'), file('Garamond')]);
    expect(refused.map((r) => r.name)).toEqual(['f.ttf', 'note.txt', 'big.ttf']);
    expect(added.map((f) => f.name)).toEqual(['Garamond']);
    expect(urls.size).toBe(1);
  });

  it('another device gets them, and a removal goes there too', async () => {
    const remote = new Remote();
    const a = device(remote);
    const b = device(remote);
    await a.fonts.add([file('Bookerly')]);
    await a.fonts.load();
    await b.fonts.load();
    expect(names(b.fonts)).toEqual(['bookerly 1']);
    await b.fonts.remove('bookerly');
    await b.fonts.load();
    expect(remote.files.size).toBe(0);
    expect(b.urls.size).toBe(0);
    await a.fonts.load();
    expect(names(a.fonts)).toEqual([]);
    expect([...a.local.map.keys()].filter((k) => k.startsWith('own-font/'))).toEqual([]);
  });

  it('without a connection it works here, and the rest follows', async () => {
    const remote = new Remote();
    const a = device(remote);
    remote.online = false;
    await a.fonts.add([file('Garamond')]);
    await a.fonts.load();
    expect(names(a.fonts)).toEqual(['own-garamond 1']);
    // Started again.
    const again = device(remote, { local: a.local });
    await again.fonts.load();
    expect(names(again.fonts)).toEqual(['own-garamond 1']);
    remote.online = true;
    await again.fonts.load();
    expect(remote.files.size).toBe(1);
    remote.online = false;
    await again.fonts.remove('own-garamond');
    remote.online = true;
    await again.fonts.load();
    expect(remote.files.size).toBe(0);
    expect(names(again.fonts)).toEqual([]);
  });

  it('removed and added again before Drive heard of it: it stays', async () => {
    const remote = new Remote();
    const a = device(remote);
    await a.fonts.add([file('Garamond')]);
    await a.fonts.load();
    remote.online = false;
    await a.fonts.remove('own-garamond');
    await a.fonts.add([file('Garamond')]);
    remote.online = true;
    await a.fonts.load();
    expect(names(a.fonts)).toEqual(['own-garamond 1']);
    expect(remote.files.size).toBe(1);
  });

  it('a damaged one in Drive, or here, keeps no other away', async () => {
    const remote = new Remote();
    const a = device(remote);
    await a.fonts.add([file('Garamond')]);
    await a.fonts.load();
    remote.files.set('fonts/a.json', '{');
    remote.files.set('fonts/b.json', '{"family":3}');
    const local = new Kv();
    await local.set('own-fonts', [null, { id: 4 }]);
    const b = device(remote, { local });
    await b.fonts.load();
    expect(names(b.fonts)).toEqual(['own-garamond 1']);
  });
});
