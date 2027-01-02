// @vitest-environment jsdom
/** The text of audiobooks: written down in one place, read everywhere. */
import { get, writable } from 'svelte/store';
import { beforeEach, expect, it, vi } from 'vitest';
import { createSpoken, type Spoken, type SpokenDeps } from '../../src/app/spoken';
import type { IndexEntry } from '../../src/core/library/index';
import type { ControllerState } from '../../src/core/player/controller';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import type { Book, Library } from '../../src/core/types';
import { makeEpub } from '../../src/dev/makeEpub';
import { Kv } from '../fakes/kv';
import type { EarName, Scribe, ScribeTrouble, ToHear } from '../../src/platform/types';

const book = (id: string, files: string[]): Book => ({ id, kind: 'file', title: id, seriesId: null, seriesIndex: null, sidecars: {}, parts: files.map((fileId) => ({ fileId, name: fileId, ext: 'mp3', size: 5 })) }) as unknown as Book;
const books = { b: book('b', ['b1', 'b2']), c: book('c', ['c1']), ebook: { ...book('ebook', []), epub: { fileId: 'ebook', name: '', size: 1 } } as Book };
const entry = (b: Book): IndexEntry => ({ bookId: b.id, partsKey: '', meta: { title: '' }, parts: b.parts.map(({ fileId }) => ({ fileId, durationMs: 10_000 })), chapters: [{ title: 'One', startMs: 0 }] });

/** One Drive for all devices. */
class Drive implements AppDataStore {
  readonly files = new Map<string, { text: string; version: string }>();
  private n = 0;
  get = vi.fn(async (name: string) => this.files.get(name) ?? null);
  put = vi.fn(async (name: string, text: string) => {
    this.files.set(name, { text, version: String(++this.n) });
    return { version: String(this.n) };
  });
  del = vi.fn(async (name: string) => void this.files.delete(name));
  list = vi.fn(async (prefix: string) => [...this.files].filter(([n]) => n.startsWith(prefix)).map(([name, { version }]) => ({ name, version })));
}
/** Says two sentences in each file, one in each piece; stops before a piece when it is told to. */
class FakeScribe implements Scribe {
  here = new Set<EarName>();
  isMobile?: true;
  can: EarName[] = ['card', 'processor', 'parakeet'];
  card: string | null = null;
  with: EarName[] = [];
  wrote: Array<{ fileId: string; fromMs: number }> = [];
  trouble: Record<string, ScribeTrouble> = {};
  loadTrouble: ScribeTrouble | null = null;
  waitAt: string | null = null;
  /** What is said instead, by file. */
  says: Record<string, string[]> = {};
  names: string[] = [];
  go = (): void => {};
  private turn = 0;
  constructor() {
    newest = this;
  }
  state = async () => ({ card: this.card, ears: this.can.map((name) => ({ name, bytes: 490, room: 600, isHere: this.here.has(name) })) });
  loadModel = vi.fn(async (ear: EarName, came: (part: number) => void) => {
    came(0.5);
    if (this.loadTrouble) throw this.loadTrouble;
    this.here.add(ear);
  });
  removeModel = vi.fn(async (ear: EarName) => void this.here.delete(ear));
  async writeDown({ fileId, fromMs, names, ear }: Parameters<Scribe['writeDown']>[0], heard: Parameters<Scribe['writeDown']>[1]): Promise<void> {
    const mine = ++this.turn;
    this.wrote.push({ fileId, fromMs });
    this.names = names;
    this.with.push(ear);
    if (this.trouble[fileId]) throw this.trouble[fileId];
    for (const [i, text] of (this.says[fileId] ?? []).entries()) heard({ toMs: (i + 1) * 20, words: text.split(' ').map((w, k) => [i * 20 + k, w, 90]) });
    if (this.says[fileId]) return;
    for (const [at, word] of [[1000, 'First'], [6000, 'Second']] as const) {
      if (this.waitAt === `${fileId}:${at}`) await new Promise<void>((done) => (this.go = done));
      if (this.turn !== mine) throw 'stopped' satisfies ScribeTrouble;
      if (at >= fromMs) heard({ toMs: at + 4000, words: [[at, word, 99], [at + 300, `${fileId}.`, 99]] });
    }
  }
  lineUp = vi.fn((_files: ToHear[]) => {});
  stop = vi.fn(() => {
    this.turn++;
    this.go();
  });
  rest = vi.fn();
}

const state = writable<ControllerState | null>(null);
const library = writable<Library>({ rootId: 'r', books, series: {}, top: [] } as Library);
const shown = writable<Library>(get(library));
const entries = writable<Record<string, IndexEntry>>(Object.fromEntries(Object.values(books).map((b) => [b.id, entry(b)])));
let drive: Drive;
let newest: FakeScribe;
let online: boolean;
const device = (over: Partial<SpokenDeps> = {}): Spoken =>
  createSpoken({ local: new Kv(), remote: drive, hasDrive: () => online, state, library, shown, entries, lastHeard: (id) => (id === 'b' ? { at: 5, bookMs: 777 } : null), now: () => new Date(), ...over });
/** Until it has nothing to do any more. */
const settled = async (spoken: Spoken): Promise<void> => {
  await vi.waitFor(() => expect(newest.rest).toHaveBeenCalled());
  newest.rest.mockClear();
  expect(get(spoken.writer!.step)).toEqual({ is: 'rest' });
};
const said = async (spoken: Spoken, id: string): Promise<string[]> => {
  const it = await spoken.textOf(id);
  return it ? it.text.wordsOf(Array.from({ length: it.text.count }, (_, i) => it.text.sentence(i)!)) : [];
};

beforeEach(() => {
  drive = new Drive();
  online = true;
  state.set(null);
});

it('loads the model, writes a book down, and another device has it', async () => {
  const scribe = new FakeScribe();
  const pc = device({ scribe });
  await pc.writer!.add('b');
  await settled(pc);
  expect(scribe.loadModel).toHaveBeenCalledOnce();
  expect(scribe.wrote.map((w) => w.fileId)).toEqual(['b1', 'b2']);
  expect(await said(pc, 'b')).toEqual(['First b1.', 'Second b1.', 'First b2.', 'Second b2.']);
  expect((await pc.textOf('b'))!.whole).toBe(true);
  expect(get(pc.writer!.queue)).toEqual([]);

  const phone = device();
  state.set({ bookId: 'b', bookMs: 0 } as ControllerState);
  await phone.sync();
  await vi.waitFor(() => expect(get(phone.now)?.whole).toBe(true));
  expect(get(phone.before)).toEqual({ bookId: 'b', heardAt: 5, bookMs: 777 });
  expect(phone.writer).toBeUndefined();
  // From then on without a connection.
  online = false;
  expect(await said(phone, 'b')).toHaveLength(4);
});

it('goes on after a stop where it was', async () => {
  const scribe = new FakeScribe();
  const local = new Kv();
  const pc = device({ scribe, local });
  scribe.waitAt = 'b2:6000';
  await pc.writer!.add('b');
  await vi.waitFor(() => expect(get(pc.writer!.step)).toMatchObject({ is: 'writing', bookId: 'b', part: 0.75 }));
  await vi.waitFor(() => expect(scribe.wrote).toHaveLength(2));
  await pc.writer!.drop('b');
  await settled(pc);
  expect((await pc.textOf('b'))!.whole).toBe(false);
  pc.stop();

  scribe.waitAt = null;
  const later = device({ scribe, local });
  await later.writer!.add('b');
  await settled(later);
  expect(scribe.wrote.at(-1)).toEqual({ fileId: 'b2', fromMs: 5000 });
  expect(await said(later, 'b')).toEqual(['First b1.', 'Second b1.', 'First b2.', 'Second b2.']);
});

it('writes down every audiobook, the one that was asked for first', async () => {
  const scribe = new FakeScribe();
  scribe.trouble = { c1: 'unknown' };
  const pc = device({ scribe });
  scribe.waitAt = 'b1:1000';
  await pc.writer!.setAll(true);
  await vi.waitFor(() => expect(scribe.wrote).toEqual([{ fileId: 'b1', fromMs: 0 }]));
  scribe.waitAt = null;
  await pc.writer!.add('c');
  await settled(pc);
  expect(scribe.wrote.map((w) => w.fileId)).toEqual(['b1', 'c1', 'b1', 'b2']); // no ebook, and c only once
  expect(get(pc.writer!.failed)).toEqual({ c: 'unknown' });
});

it('on a phone it waits for Wi-Fi, and one that is too weak offers nothing', async () => {
  const scribe = new FakeScribe();
  scribe.isMobile = true;
  scribe.can = ['parakeet'];
  scribe.loadTrouble = 'wifi';
  const phone = device({ scribe });
  expect(get(phone.writer!.isAble)).toBe(false); // not known yet
  phone.start();
  await vi.waitFor(() => expect(get(phone.writer!.isAble)).toBe(true));
  await phone.writer!.add('c');
  await vi.waitFor(() => expect(get(phone.writer!.step)).toEqual({ is: 'waiting', why: 'wifi' }));
  scribe.loadTrouble = null;
  scribe.rest.mockClear();
  phone.writer!.again();
  await settled(phone);
  expect(await said(phone, 'c')).toHaveLength(2);
  expect(scribe.lineUp.mock.calls.map(([files]) => files.map(({ fileId, fromMs }) => `${fileId}:${fromMs}`).join(' ')).at(-1)).toBe('');

  const weak = new FakeScribe();
  weak.isMobile = true;
  weak.can = [];
  const old = device({ scribe: weak });
  old.start();
  await vi.waitFor(() => expect(weak.rest).toHaveBeenCalled());
  expect(get(old.writer!.isAble)).toBe(false);
  expect(get(old.writer!.ears)).toBe(null);
});

it('lines up all that is left, for a phone that goes on while the page is halted', async () => {
  const scribe = new FakeScribe();
  scribe.isMobile = true;
  scribe.can = ['parakeet'];
  scribe.waitAt = 'c1:6000';
  const phone = device({ scribe });
  const lined = (): string => scribe.lineUp.mock.lastCall?.[0].map(({ bookId, fileId, fromMs }) => `${bookId} ${fileId} ${fromMs}`).join(', ') ?? '';
  await phone.writer!.add('c');
  await vi.waitFor(() => expect(scribe.wrote).toHaveLength(1));
  const alone = lined();
  expect(alone).toMatch(/^c c1 0/);
  await phone.writer!.add('b');
  expect(lined()).toBe(`${alone}, b b1 0, b b2 0`);
  await phone.writer!.drop('b');
  expect(lined()).toBe(alone);
  scribe.waitAt = null;
  scribe.go();
  await settled(phone);
  expect(lined()).toBe('');
});

it('waits without a connection, and does not load a bad model over and over', async () => {
  const scribe = new FakeScribe();
  scribe.trouble = { c1: 'offline' };
  const pc = device({ scribe });
  await pc.writer!.add('c');
  await vi.waitFor(() => expect(get(pc.writer!.step)).toEqual({ is: 'waiting', why: 'offline' }));
  scribe.trouble = {};
  window.dispatchEvent(new Event('online'));
  await settled(pc);
  expect(await said(pc, 'c')).toHaveLength(2);
  pc.stop();

  const bad = new FakeScribe();
  bad.loadTrouble = 'failed';
  const other = device({ scribe: bad });
  await other.writer!.setAll(true);
  await vi.waitFor(() => expect(get(other.writer!.step)).toEqual({ is: 'stuck' }));
  expect(bad.loadModel).toHaveBeenCalledOnce();
  bad.loadTrouble = null;
  other.writer!.again();
  await settled(other);
  expect(get(other.books)).toEqual(new Set(['b', 'c']));
});

it('keeps what was written without a connection, and sends it later', async () => {
  online = false;
  const pc = device({ scribe: new FakeScribe() });
  await pc.writer!.add('c');
  await settled(pc);
  expect(drive.files.size).toBe(0);
  online = true;
  await pc.sync();
  expect([...drive.files.keys()]).toEqual(['transcripts/c.json']);
});

it('forgets a text everywhere, and does not write it again by itself', async () => {
  const scribe = new FakeScribe();
  const pc = device({ scribe });
  await pc.writer!.setAll(true);
  await settled(pc);
  const phone = device();
  await phone.sync();
  expect(await said(phone, 'c')).toHaveLength(2);
  await pc.writer!.forget('c');
  expect(drive.files.has('transcripts/c.json')).toBe(false);
  expect(await pc.textOf('c')).toBeNull();
  // Drive's list can be late: once may be a mistake.
  await phone.sync();
  expect(await said(phone, 'c')).toHaveLength(2);
  await phone.sync();
  expect(await phone.textOf('c')).toBeNull();
  expect(scribe.wrote.filter((w) => w.fileId === 'c1')).toHaveLength(1);
});

it('gives Explain the text as a book', async () => {
  const pc = device({ scribe: new FakeScribe() });
  await pc.writer!.add('c');
  await settled(pc);
  const { text } = (await pc.textOf('c'))!;
  const it = pc.asBook('c', text);
  expect(pc.asBook('c', text)).toBe(it);
  expect(await it.files.text('0')).toContain('<p>First c1.</p><p>Second c1.</p>');
  expect(get(it.toc)).toEqual([{ title: 'One', place: { chapter: 0, unit: 0 } }]);
});

it('a text that was forgotten while it was on its way to Drive does not come back', async () => {
  const pc = device({ scribe: new FakeScribe() });
  let arrive = (): void => {};
  const put = drive.put.getMockImplementation()!;
  drive.put.mockImplementation(async (name, text) => {
    await new Promise<void>((done) => (arrive = done));
    return put(name, text);
  });
  await pc.writer!.add('c');
  await vi.waitFor(() => expect(drive.put).toHaveBeenCalled());
  await pc.writer!.forget('c');
  arrive();
  await vi.waitFor(() => expect(drive.del).toHaveBeenCalledTimes(2));
  expect([...drive.files.keys()]).toEqual([]);
});

const TALE = Array.from({ length: 60 }, (_, i) => `On night ${i} old Teskarin lit lamp ${i} and told Maravel of ship ${i * 3}.`);
const ebook = async (title: string, lines: string[]): Promise<Blob & { name: string }> =>
  new File([(await makeEpub({ title, chapters: [{ path: 'one.xhtml', title: 'One', body: lines.map((l) => `<p>${l}</p>`).join('') }] } as never)) as Uint8Array<ArrayBuffer>], `${title}.epub`);
const misheard = TALE.map((l) => l.replace('Teskarin', 'Tess Karen').replace('Maravel', 'marvel'));

it('takes the names and the spelling from the ebook, which stays here', async () => {
  const scribe = new FakeScribe();
  scribe.says = { b1: misheard.slice(0, 30), b2: misheard.slice(30) };
  const local = new Kv();
  const pc = device({ scribe, local });
  await pc.writer!.giveEbook('b', await ebook('Lamps', TALE));
  expect(await pc.writer!.helperOf('b')).toEqual({ name: 'Lamps.epub', isOwn: false });
  await pc.writer!.add('b');
  await settled(pc);
  expect(scribe.names).toEqual(['Teskarin', 'Maravel']);
  const lines = await said(pc, 'b');
  expect(lines.filter((l) => /Karen|marvel/.test(l)).length).toBeLessThanOrEqual(1);
  expect((await pc.textOf('b'))!.mended).toBe(true);
  // Of no more use; and Drive got the text, but not the ebook.
  expect(await local.keys('spoken-ebook/')).toEqual([]);
  expect([...drive.files.keys()]).toEqual(['transcripts/b.json']);
});

it('corrects what is written down already, and takes no other ebook', async () => {
  const scribe = new FakeScribe();
  scribe.says = { b1: misheard.slice(0, 30), b2: misheard.slice(30) };
  const pc = device({ scribe });
  await pc.writer!.add('b');
  await settled(pc);
  expect((await said(pc, 'b'))[5]).toContain('Tess Karen');
  const other = Array.from({ length: 60 }, (_, i) => `The train number ${i} to the north was late again, so we waited.`);
  await expect(pc.writer!.giveEbook('b', await ebook('Trains', other))).rejects.toMatchObject({ why: 'other' });
  expect((await pc.textOf('b'))!.mended).toBe(false);
  await pc.writer!.giveEbook('b', await ebook('Lamps', TALE));
  expect((await said(pc, 'b'))[5]).toContain('Teskarin');
  await vi.waitFor(() => expect(drive.files.get('transcripts/b.json')!.text).toContain('"mended":true'));
  expect(scribe.wrote).toHaveLength(2);
});

it('leaves the text as it was heard when the ebook is of another book', async () => {
  const scribe = new FakeScribe();
  scribe.says = { b1: misheard.slice(0, 30), b2: misheard.slice(30) };
  const pc = device({ scribe, ebookOf: () => ({ name: 'Trains', text: async () => Array.from({ length: 90 }, (_, i) => `The train number ${i} to the north was late.`).join('\n') }) });
  expect(await pc.writer!.helperOf('b')).toEqual({ name: 'Trains', isOwn: true });
  await pc.writer!.add('b');
  await settled(pc);
  expect(get(pc.writer!.strangers).has('b')).toBe(true);
  expect(await said(pc, 'b')).toEqual(misheard);
  expect((await pc.textOf('b'))!.mended).toBe(false);
});

it('listens with the graphics card where there is one, with what is here already, or with what was chosen', async () => {
  const first = new FakeScribe();
  const plain = device({ scribe: first });
  await plain.writer!.add('b');
  await settled(plain);
  expect(first.with).toEqual(['processor', 'processor']);

  const scribe = new FakeScribe();
  scribe.card = 'A card';
  const local = new Kv();
  const pc = device({ scribe, local });
  await pc.writer!.add('c');
  await settled(pc);
  expect(scribe.with).toEqual(['card']);
  expect(get(pc.writer!.ears)).toMatchObject({ card: 'A card', now: { name: 'card', isHere: true } });
  await pc.writer!.setEar('parakeet');
  expect(scribe.here.has('parakeet')).toBe(false); // it comes when it is needed
  await pc.writer!.add('b');
  await settled(pc);
  expect(scribe.with.slice(1)).toEqual(['parakeet', 'parakeet']);
  await pc.writer!.removeEar('card');
  expect(get(pc.writer!.ears)!.now.name).toBe('parakeet');

  const kept = new FakeScribe();
  kept.card = 'A card';
  kept.here.add('parakeet');
  drive = new Drive();
  const old = device({ scribe: kept });
  await old.writer!.add('c');
  await settled(old);
  expect(kept.loadModel).not.toHaveBeenCalled();
  expect(kept.with).toEqual(['parakeet']);
});
