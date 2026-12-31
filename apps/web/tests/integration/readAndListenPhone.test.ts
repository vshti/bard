// @vitest-environment jsdom
/** Plan 4.5: an ebook on the phone: its page and its voice in Bard, and the voice alone while Bard is off the screen. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpenedBook } from '../../src/app/reading';
import type { PlaceState } from '../../src/core/reading/readingPlace';
import { heldKey } from '../../src/core/reading/readingPlace';
import { toFilePlace, toTextPlace, type TextPlace } from '../../src/core/reading/units';
import type { FilePlace } from '../../src/core/sync/place';
import type { ProgressRecord } from '../../src/core/sync/records';
import { makeEpub, smilOf } from '../../src/dev/makeEpub';
import { controllerState, library } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive } from './fakeDrive';

const EBOOK = 'e-tide';
const SENTENCE = 50;
const SOUND_MS = 4000;
const PAGE = 500; // ten sentences
const NAME = `progress/${EBOOK}.json`;
const nth = Array.from({ length: 100 }, (_, i) => i);
/** 100 sentences, each with its own sound. */
const spoken = (k: number) => ({
  path: `c${k}.xhtml`,
  title: `Chapter ${k}`,
  body: nth.map((i) => `<p id="s${i}">${`Sentence ${i} of ${k} `.padEnd(SENTENCE - 1, 'x')}.</p>`).join(''),
  smil: smilOf(`c${k}.xhtml`, `a${k}.mp3`, nth.map((i) => [`s${i}`, i * 4, i * 4 + 4])),
});
const silent = { path: 'after.xhtml', title: 'Afterword', body: `<p>${'z'.repeat(4000)}</p>` };

let epub: Uint8Array;
let drive: FakeDrive;
let phone: Phone;
beforeEach(async () => {
  epub ??= await makeEpub({ title: 'Tide', narrationMs: 800_000, chapters: [spoken(1), spoken(2), silent], files: { 'a1.mp3': new Uint8Array(500), 'a2.mp3': new Uint8Array(700) } });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-29T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  drive.addFile(ids.root, { id: EBOOK, name: 'tide.epub', mimeType: 'application/epub+zip', bytes: epub });
  phone = new Phone(drive);
  await import('../../src/vendor/foliate-js/epub'); // the first time takes long, and no clock runs here
});
let reader: Reader | null = null;
afterEach(() => {
  reader?.close();
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The reader without its look: which page shows, and what was turned. */
class Reader {
  opened!: OpenedBook;
  page: TextPlace = { chapter: -1, unit: 0 };
  /** Every page that Bard went to by itself. */
  readonly went: number[][] = [];
  /** Another page than the one that is spoken was turned to. */
  isAway = false;
  private detach: () => void = () => {};
  static async open(): Promise<Reader> {
    const r = (reader = new Reader());
    const opening = phone.ctx.reading.open(EBOOK, async (p) => {
      r.show(p);
      r.went.push(r.at());
    });
    opening.then((o) => (r.opened = o), () => {});
    for (let i = 0; i < 100 && !r.opened; i++) await rest();
    for (let i = 0; i < 100 && !get(r.opened.chapters).counted; i++) await rest();
    if (r.went.length === 0) r.show(r.opened.start); // Drive can have answered already
    r.detach = phone.ctx.voice.attach(r.opened, () => ({ place: r.page, end: { ...r.page, unit: r.page.unit + PAGE } }));
    const unfollow = phone.ctx.voice.state.subscribe(({ playing, sentence }) => {
      if (playing && sentence && !r.isAway) r.show(r.file(sentence.place.chapter, sentence.place.unit));
    });
    const { detach } = r;
    r.detach = () => (unfollow(), detach());
    await wait(2_000);
    return r;
  }
  get list() {
    return get(this.opened.chapters).list;
  }
  /** The nav file is no chapter: the first one that is spoken is 0. */
  private show(p: FilePlace | null): void {
    const at = p ? toTextPlace(p, EBOOK, this.list) : { chapter: 0, unit: 0 };
    this.page = { chapter: at.chapter, unit: Math.floor(at.unit / PAGE) * PAGE };
  }
  at = (): number[] => [this.page.chapter, this.page.unit];
  file = (chapter: number, unit: number): FilePlace => toFilePlace({ chapter, unit }, EBOOK, this.list);
  async turn(chapter: number, unit: number): Promise<void> {
    this.page = { chapter, unit };
    this.isAway = get(phone.ctx.voice.state).playing;
    await this.opened.place.turned({ place: this.file(chapter, unit), atEnd: false });
    await rest();
  }
  async play(): Promise<void> {
    void phone.ctx.voice.play();
    await wait(3_000);
  }
  state = (): PlaceState => get(this.opened.place.state);
  close(): void {
    this.detach();
    this.opened?.close();
    reader = null;
  }
}
const inDrive = (): ProgressRecord => JSON.parse(drive.appData(NAME)!.text) as ProgressRecord;
/** Sentence `i` of a sound is heard. */
const hear = (part: number, i: number): void => phone.native.hear(i * SOUND_MS + 1000, part);
const spot = (): number[] => [phone.player.loaded!.partIndex, phone.player.loaded!.offsetMs];
const textMs = (chapter: number, unit: number): number => (chapter * 100 * SENTENCE + unit) * 60;
async function away(ms = 20_000): Promise<void> {
  await phone.leave();
  await wait(ms);
  expect(phone.native.ownsPlace).toBe(true);
}
async function back(): Promise<void> {
  await phone.comeBack();
  await wait(3_000);
}

/** The reader is open, and the voice speaks since this page. */
async function listening(chapter = 0, unit = 1000): Promise<Reader> {
  await phone.boot();
  const r = await Reader.open();
  await r.turn(chapter, unit);
  await r.play();
  expect(get(controllerState)).toMatchObject({ bookId: EBOOK, playing: true });
  return r;
}

describe('listening goes on while Bard is off the screen', () => {
  it('and the page goes to what is spoken when Bard is back, in the middle of it', async () => {
    const r = await listening();
    expect(spot()).toEqual([0, 20 * SOUND_MS]);
    await away();
    hear(1, 33);
    expect(phone.native.kept).toMatchObject({ partFileId: `${EBOOK}!OEBPS/a2.mp3`, bookPositionMs: textMs(1, 33 * SENTENCE) });
    phone.player.calls.length = 0;
    await back();
    expect(get(controllerState)).toMatchObject({ playing: true });
    expect(phone.player.calls.filter((c) => /load|play|pause|seek/.test(c))).toEqual([]);
    expect(get(phone.ctx.voice.state)).toMatchObject({ playing: true, sentence: { index: 133 } });
    // Paused now, the page has the place from there on.
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(1, 2000);
    await wait(5_000);
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(1, 2000), partFileId: `${EBOOK}!OEBPS/c2.xhtml` });
  });

  it('paused there, the page moves to what was heard last, and Play goes on at that moment', async () => {
    const r = await listening();
    await away();
    hear(1, 33);
    phone.native.stop();
    await wait(60_000);
    await back();
    expect(r.at()).toEqual([1, 1500]);
    expect(r.state().bar).toBeNull();
    await r.play();
    expect(spot()).toEqual([1, 33 * SOUND_MS + 1000]);
  });

  it('ended by Android with the page: the next start opens the book where it was heard last', async () => {
    await listening();
    await away();
    phone.kill();
    hear(1, 33);
    phone.native.stop();
    phone.native.send();
    phone.native.restart();
    reader = null;
    await phone.boot();
    const r = await Reader.open();
    expect(r.at()).toEqual([1, 1500]);
    expect(inDrive()).toMatchObject({ partFileId: `${EBOOK}!OEBPS/a2.mp3`, bookPositionMs: textMs(1, 33 * SENTENCE) });
  });
});

describe('Bard left with a page open', () => {
  it('Play outside starts with the page, and coming back finds it further on', async () => {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(1, 2500);
    await away();
    expect(phone.native.handoff!.goTo).toMatchObject({ partFileId: `${EBOOK}!OEBPS/a2.mp3`, partOffsetMs: 50 * SOUND_MS });
    phone.native.play();
    expect(spot()).toEqual([1, 50 * SOUND_MS]);
    hear(1, 72);
    phone.native.stop();
    await back();
    expect(r.at()).toEqual([1, 3500]);
    await phone.ctx.sync.flush();
    await rest();
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(1, 72 * SENTENCE) });
  });

  it('and nothing heard: the page is as it was, and counts on', async () => {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(1, 2500);
    await away(60_000);
    phone.player.calls.length = 0;
    await back();
    expect([r.at(), r.went]).toEqual([[1, 2500], []]);
    expect(phone.player.calls.filter((c) => /load|play|seek/.test(c))).toEqual([]);
    expect(inDrive()).toMatchObject({ partFileId: `${EBOOK}!OEBPS/c2.xhtml`, bookPositionMs: textMs(1, 2500) });
    await r.turn(1, 3000);
    await wait(5_000);
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(1, 3000) });
  });

  it('closed just before: Play outside starts with it all the same', async () => {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(1, 2500);
    r.close();
    await away();
    phone.native.play();
    expect(spot()).toEqual([1, 50 * SOUND_MS]);
  });

  it('after the last spoken words: nothing plays outside, and the page stays', async () => {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(2, 1500);
    await away();
    phone.native.play();
    expect(phone.player.state).not.toBe('playing');
    await back();
    expect(r.at()).toEqual([2, 1500]);
    expect(inDrive()).toMatchObject({ partFileId: `${EBOOK}!OEBPS/after.xhtml`, bookPositionMs: textMs(2, 1500) });
  });

  it('never listened to: pages count again after a while away', async () => {
    await phone.boot();
    const r = await Reader.open();
    await r.turn(0, 500);
    await away();
    await back();
    expect(r.at()).toEqual([0, 500]);
    await r.turn(0, 1000);
    await wait(5_000);
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(0, 1000) });
  });

  it('read on elsewhere meanwhile: it goes there, and offers the way back', async () => {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(1, 500);
    await wait(5_000);
    await away(60_000);
    const at = new Date().toISOString();
    drive.putAppData(NAME, JSON.stringify({ ...inDrive(), ...r.file(1, 4000), listenedAt: at, updatedAt: at, deviceId: 'boox', deviceName: 'Boox' }));
    await wait(5_000);
    await back();
    expect(r.at()).toEqual([1, 4000]);
    expect(r.state().bar).toMatchObject({ kind: 'moved', deviceName: 'Boox' });
  });
});

describe('Bard comes back slowly', () => {
  /** Paused at 0:1500; then Play outside, up to 1:4000. */
  async function heardOn(): Promise<Reader> {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(0, 1500);
    await away();
    phone.native.play();
    hear(1, 80);
    phone.native.stop();
    await wait(60_000);
    phone.native.latencyMs = 300;
    phone.native.showAgain();
    await wait(100);
    return r;
  }

  it('a page turned before the place is back gives way to what was heard, and Undo brings it back', async () => {
    const r = await heardOn();
    await r.turn(0, 2000);
    await wait(10_000);
    expect(r.at()).toEqual([1, 4000]);
    expect(r.state().bar).toMatchObject({ kind: 'moved', heard: true });
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(1, 4000) });
    expect(phone.kv.map.has(heldKey(EBOOK))).toBe(false);
    await r.opened.place.undo();
    await wait(5_000);
    expect(r.at()).toEqual([0, 2000]);
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(0, 2000) });
  });

  it('the page of what was heard, turned to by hand, counts', async () => {
    const r = await heardOn();
    await r.turn(1, 4000);
    await wait(10_000);
    expect(r.at()).toEqual([1, 4000]);
    expect(r.state().bar).toBeNull();
  });

  it('nothing was heard: the turned page counts', async () => {
    const r = await listening();
    phone.ctx.voice.pause();
    await wait(3_000);
    await r.turn(0, 1500);
    await away();
    phone.native.latencyMs = 300;
    phone.native.showAgain();
    await wait(100);
    await r.turn(0, 3500);
    await wait(10_000);
    expect([r.at(), r.state().bar]).toEqual([[0, 3500], null]);
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(0, 3500) });
  });

  it('it left and was back before the page was stored: the page keeps its place', async () => {
    const { set } = phone.kv;
    let isSlow = false;
    phone.kv.set = async (key: string, value: unknown) => {
      if (isSlow && key === heldKey(EBOOK)) {
        isSlow = false;
        await new Promise((resolve) => setTimeout(resolve, 6000));
      }
      return set.call(phone.kv, key, value);
    };
    await phone.boot();
    const r = await Reader.open();
    await r.turn(0, 500);
    await wait(5_000);
    drive.offline = true;
    await wait(400_000);
    isSlow = true;
    void r.turn(0, 2500);
    await wait(100);
    await phone.leave();
    await wait(4_000);
    await back();
    await wait(10_000);
    drive.offline = false;
    phone.ctx.reading.online();
    await wait(90_000);
    await r.turn(0, 3500);
    await wait(5_000);
    expect(inDrive()).toMatchObject({ bookPositionMs: textMs(0, 3500) });
  });
});

describe('after listening outside', () => {
  async function heardAndBack(): Promise<Reader> {
    const r = await listening();
    await away();
    hear(0, 33);
    phone.native.stop();
    await wait(60_000);
    return r;
  }

  it('a page turned while Bard comes back a second time is where Play outside starts', async () => {
    const r = await heardAndBack();
    await back();
    expect(r.at()).toEqual([0, 1500]);
    await away();
    phone.native.latencyMs = 300;
    phone.native.showAgain();
    await wait(100);
    await r.turn(0, 3500);
    await wait(10_000);
    phone.native.latencyMs = 0;
    await away();
    phone.native.play();
    expect(spot()).toEqual([0, 70 * SOUND_MS]);
  });

  it.each(['outside', 'on headphones, with Bard on the screen'])('a page turned offline still counts after Bard was away and back: Play %s', async (how) => {
    const r = await heardAndBack();
    drive.offline = true;
    await back();
    await r.turn(1, 2500);
    await wait(10_000);
    await away();
    await back();
    await wait(10_000);
    expect(r.at()).toEqual([1, 2500]);
    if (how === 'outside') {
      await away();
      phone.native.play();
    } else {
      void phone.ctx.controller.togglePlay();
      await wait(5_000);
    }
    expect(spot()).toEqual([1, 50 * SOUND_MS]);
  });
});

describe('pages turned without a connection', () => {
  it('are known to the native part at once: Play outside starts there after Android ended Bard on the screen', async () => {
    const r = await listening(0, 500);
    phone.ctx.voice.pause();
    await wait(5_000);
    await r.turn(0, 1000);
    drive.offline = true;
    await wait(400_000);
    await r.turn(1, 2500);
    await wait(5_000);
    expect(phone.native.handoff!.goTo).toMatchObject({ bookPositionMs: textMs(1, 2500) });
    reader = null;
    phone.kill();
    phone.native.restart();
    phone.native.play();
    expect(spot()).toEqual([1, 50 * SOUND_MS]);
  });

  it('and with the book closed too, until Drive has answered', async () => {
    const r = await listening(0, 500);
    phone.ctx.voice.pause();
    await wait(5_000);
    drive.offline = true;
    await wait(400_000);
    await r.turn(1, 2500);
    r.close();
    await wait(5_000);
    expect(phone.native.handoff!.goTo).toMatchObject({ bookPositionMs: textMs(1, 2500) });
    await away();
    phone.native.play();
    expect(spot()).toEqual([1, 50 * SOUND_MS]);
  });
});

it('an ebook whose size the library doesn\'t know, or has from before, plays outside all the same', async () => {
  const file = drive['files'].get(EBOOK)!;
  file.size = '0';
  await phone.boot();
  file.size = String(epub.length);
  const r = await Reader.open();
  await r.turn(0, 1000);
  await r.play();
  phone.ctx.voice.pause();
  await wait(3_000);
  await r.turn(1, 2500);
  await away();
  expect(phone.native.handoff!.book.parts[1]!.inside).toMatchObject({ of: epub.length });
  phone.native.play();
  expect(spot()).toEqual([1, 50 * SOUND_MS]);
});

it('the narration goes to the native part once, before the hand-off that names it, and an audiobook has none', async () => {
  await phone.boot();
  await phone.open(BOOK);
  expect(phone.native.handoff!.book).toMatchObject({ narration: null, whole: true });
  expect(phone.native.calls).not.toContain('putNarration');
  const r = await Reader.open();
  await r.turn(0, 1000);
  await r.play();
  await wait(2_000);
  const { book } = phone.native.handoff!;
  expect(book).toMatchObject({ id: EBOOK, whole: false, narration: expect.any(String) });
  expect(book.parts[1]!.inside).toMatchObject({ fileId: EBOOK, size: 700, of: epub.length });
  expect(phone.native.tables.has(book.narration!)).toBe(true);
  await away();
  await back();
  expect(phone.native.calls.filter((c) => c === 'putNarration')).toHaveLength(1);
});

/** Whatever is done in whatever order: the place is where the reader was last, by page or by ear, in Bard or outside. */
async function story(seed: number): Promise<void> {
  let a = seed * 0x9e3779b9;
  const pick = (below: number): number => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
  const log: string[] = [];
  const tell = (what: string): void => { log.push(what); if (process.env.DBG) console.log(what, phone.player.state, JSON.stringify(phone.kv.map.get(heldKey(EBOOK))), JSON.stringify(phone.kv.map.get(NAME.replace('.json','')))?.slice(0,400), JSON.stringify(phone.native.handoff?.goTo)); };
  const playing = (): boolean => phone.player.state === 'playing' && !!phone.player.loaded;
  const spokenNow = (): number => spot()[0]! * 5000 + Math.floor(spot()[1]! / SOUND_MS) * SENTENCE;
  let isOut = false;
  /** Of the text, in characters from its start. */
  let last = 0;
  /** The same when Bard left the screen. */
  let leftAt = 0;
  const lineOf = (p: FilePlace): number => Math.round(p.bookPositionMs / 60);
  const stored = (): number => {
    const held = phone.kv.map.get(heldKey(EBOOK)) as { place: FilePlace; at: string } | undefined;
    const record = phone.kv.map.get(NAME.replace('.json', '')) as ProgressRecord | undefined;
    const isLate = held && !(record && Date.parse(record.listenedAt!) > Date.parse(held.at));
    return isLate ? lineOf(held.place) : record ? lineOf(record as FilePlace) : 0;
  };
  const check = (): void => {
    const tale = `seed ${seed}: ${log.join(', ')}`;
    if (isOut || playing()) return;
    expect(stored(), tale).toBe(last);
    if (reader && !reader.isAway) expect(reader.page.chapter * 5000 + reader.page.unit, tale).toBe(Math.floor(last / PAGE) * PAGE);
  };
  await phone.boot();
  await Reader.open();
  for (let step = 0; step < 25; step++) {
    const what = pick(10);
    if (isOut) {
      if (what < 3 && playing()) {
        const [part, i] = [pick(2), pick(99)];
        tell(`hears ${part}:${i}`);
        hear(part, i);
      } else if (what < 6) {
        if (playing()) phone.native.stop();
        else if (phone.native.handoff) phone.native.play();
        tell(playing() ? 'plays outside' : 'silent outside');
      } else if (what === 6) {
        tell('sent');
        if (!drive.offline) phone.native.send();
      } else {
        const isSent = !phone.native.kept && !phone.kv.map.has(`syncq/${NAME}`) && !phone.kv.map.has(heldKey(EBOOK)) && drive.appData(NAME) && lineOf(inDrive() as FilePlace) === last;
        const isElsewhere = what === 7 && !playing() && !drive.offline && isSent;
        if (isElsewhere) {
          const [chapter, unit] = [pick(3), pick(8) * PAGE];
          tell(`Boox reads ${chapter},${unit}`);
          await wait(60_000);
          const at = new Date().toISOString();
          const place = { partFileId: `${EBOOK}!OEBPS/${['c1', 'c2', 'after'][chapter]}.xhtml`, partOffsetMs: unit * 60, bookPositionMs: textMs(chapter, unit) };
          drive.putAppData(NAME, JSON.stringify({ ...inDrive(), ...place, finished: false, listenedAt: at, updatedAt: at, deviceId: 'boox', deviceName: 'Boox' }));
          last = chapter * 5000 + unit;
        }
        tell('comes back');
        if (what === 9) {
          tell('anew');
          reader = null;
          phone.kill();
          await phone.boot();
          await wait(2_000);
        } else if (reader && !playing() && !isElsewhere && pick(3) === 0) {
          const p = pick(2) * 5000 + pick(8) * PAGE;
          tell(`turns ${p} at once`);
          phone.native.latencyMs = 300;
          phone.native.showAgain();
          await wait(100);
          await reader.turn(Math.floor(p / 5000), p % 5000);
          await wait(5_000);
          phone.native.latencyMs = 0;
          // What was heard since comes first, unless it is near.
          if (stored() === p) {
            if (Math.abs(last - leftAt) > 2 * PAGE) expect(Math.abs(p - last), `seed ${seed}: ${log.join(', ')}`).toBeLessThanOrEqual(PAGE);
            last = p;
          }
        } else await back();
        isOut = false;
        await wait(5_000);
        // Nobody looks for the place of a book that isn't open.
        if (isElsewhere && !reader) await Reader.open();
      }
      if (playing()) last = spokenNow();
    } else if (what === 0 || what === 1) {
      tell('leaves');
      await away(pick(2) ? 20_000 : 60_000);
      isOut = true;
      leftAt = last;
    } else if (!reader) {
      tell('opens');
      await Reader.open();
    } else if (what < 5) {
      const to = [pick(3), pick(8) * PAGE] as const;
      tell(`turns ${to}`);
      const speaks = playing();
      await reader.turn(...to);
      if (!speaks) last = to[0] * 5000 + to[1];
    } else if (what < 7) {
      if (playing()) phone.ctx.voice.pause();
      else await reader.play();
      tell(playing() ? 'plays' : 'silent');
      if (playing()) last = spokenNow();
    } else if (what === 7 && playing()) {
      const [part, i] = [pick(2), pick(99)];
      tell(`hears ${part}:${i}`);
      phone.player.reach(i * SOUND_MS + 1000, part);
      last = spokenNow();
    } else if (what === 8) {
      tell('closes');
      reader.close();
    } else {
      drive.offline = !drive.offline;
      tell(drive.offline ? 'offline' : 'online');
      if (!drive.offline) phone.ctx.reading.online();
    }
    await wait([500, 4_000, 70_000][pick(3)]!);
    check();
  }
  if (isOut) await back();
  if (playing()) await phone.ctx.controller.pausePlaying();
  drive.offline = false;
  if (!reader) await Reader.open();
  phone.ctx.reading.online();
  await wait(90_000);
  await phone.ctx.sync.flush();
  await rest();
  isOut = false;
  tell('the end');
  check();
  if (drive.appData(NAME)) expect(lineOf(inDrive() as FilePlace), `seed ${seed}: ${log.join(', ')}`).toBe(last);
  else expect(last).toBe(0);
}

const SEEDS = Number(process.env.STORIES ?? 25);
it.each(Array.from({ length: SEEDS }, (_, i) => i + Number(process.env.FROM ?? 1)))('a random story, %i', (seed) => story(seed), 60_000);

describe('one speed for listening and one for reading along', () => {
  const speeds = (): unknown[] => [get(controllerState)!.speed, get(phone.ctx.voice.state).speed];

  it('until one is chosen on the page there is one speed; then each comes back with its own place', async () => {
    let r = await listening();
    phone.ctx.voice.pause();
    r.close();
    await wait(3_000);
    phone.ctx.services.setSpeed(1.6);
    await wait(3_000);
    r = await Reader.open();
    expect(speeds()).toEqual([1.6, 1.6]);
    await r.play();
    phone.ctx.voice.setSpeed(1.2);
    expect(speeds()).toEqual([1.2, 1.2]);
    // The page closes while it speaks: from here on it is listening.
    r.close();
    expect(get(controllerState)).toMatchObject({ playing: true, speed: 1.6 });
    phone.ctx.services.setSpeed(1.8);
    await wait(3_000);
    r = await Reader.open();
    expect(speeds()).toEqual([1.2, 1.2]);
    r.close();
    expect(get(controllerState)!.speed).toBe(1.8);
  });

  it('both are there after a restart, whichever one the place was stored with', async () => {
    let r = await listening();
    phone.ctx.voice.setSpeed(1.4);
    phone.ctx.voice.pause();
    await wait(5_000);
    expect(inDrive().speed).toBe(1.4);
    r.close();
    await wait(3_000);
    phone.kill();
    phone.native.restart();
    await phone.boot();
    await phone.ctx.openBook(get(library).books[EBOOK]!);
    await wait(3_000);
    expect(get(controllerState)).toMatchObject({ bookId: EBOOK, speed: 1 });
    r = await Reader.open();
    expect(speeds()).toEqual([1.4, 1.4]);
  });

  it('with the page open the screen goes off: it speaks on as it did, with the book’s own sound', async () => {
    await listening();
    phone.ctx.voice.setSpeed(1.4);
    phone.ctx.services.setEffects(EBOOK, { volumeBoost: true });
    await away();
    expect(phone.native.handoff).toMatchObject({ speed: 1.4, settings: { volumeBoost: true, skipSilence: false } });
    await back();
    expect(speeds()).toEqual([1.4, 1.4]);
  });
});
