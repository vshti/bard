/** Plan 4.3 Task 5: the voice and the page of one book: who has the place, and which sentence is spoken. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeHeldPage } from '../../src/app/voice';
import { BOOK, Drive, settle, START } from '../core/player/placeDevices';
import { heldKey } from '../../src/core/reading/readingPlace';
import { entry, filed, listen, n, PAGE, textBook, voiceDevice } from './voiceDevice';

let drive: Drive;
beforeEach(() => {
  vi.useFakeTimers({ now: START });
  drive = new Drive();
});
afterEach(() => void vi.useRealTimers());

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const spot = (d: ReturnType<typeof voiceDevice>): number[] => [d.player.part, Math.round(d.player.ms)];

/** Opened, asked, and turned to this page. */
async function reader(chapter: number, unit: number, id = 'a') {
  const d = voiceDevice(drive, id);
  await d.read();
  await pass(1000);
  await d.turn(chapter, unit);
  return d;
}

describe('Listen from here', () => {
  it('starts with the sentence that holds the word, not with the page’s first', async () => {
    const d = await reader(1, 0);
    void d.voice.playFrom({ chapter: 1, unit: 1010 });
    await settle();
    expect(d.playing()).toBe(true);
    expect(d.state()).toMatchObject({ playing: true, sentence: { index: 20 } });
    expect(spot(d)).toEqual([0, 80_000]);
  });

  it('at the first letter of a sentence, with that one, also when it speaks already', async () => {
    const d = await reader(1, 0);
    await listen(d);
    await pass(3000);
    void d.voice.playFrom({ chapter: 1, unit: 1000 });
    await settle();
    expect(d.playing()).toBe(true);
    expect(spot(d)).toEqual([0, 80_000]);
    expect(d.state().sentence?.index).toBe(20);
  });

  it('while Play is still on its way, it stays "getting" until the second one plays', async () => {
    const d = await reader(1, 0);
    let first: () => void = () => {};
    d.slowly(new Promise<void>((r) => (first = r)));
    void d.voice.play();
    await settle();
    let second: () => void = () => {};
    d.slowly(new Promise<void>((r) => (second = r)));
    void d.voice.playFrom({ chapter: 1, unit: 1010 });
    first();
    await settle();
    expect(d.state().status).toBe('getting');
    second();
    await settle();
    expect(d.state()).toMatchObject({ playing: true, status: 'ready', sentence: { index: 20 } });
  });

  it('says that the book was replaced, when that is why it cannot tell the sentence', async () => {
    const d = await reader(1, 0);
    await listen(d);
    d.unread();
    void d.voice.playFrom({ chapter: 1, unit: 1010 });
    await settle();
    expect(d.state()).toMatchObject({ playing: true, status: 'changed' });
  });

  it('after the last sentence it says so, and what speaks goes on', async () => {
    const d = await reader(1, 0);
    await listen(d);
    void d.voice.playFrom({ chapter: 2, unit: 5000 });
    await settle();
    expect(d.state().status).toBe('over');
    expect(d.playing()).toBe(true);
  });
});

describe('Play on a page', () => {
  it('starts at the first sentence that begins on it', async () => {
    const d = await reader(1, 1010); // in the middle of the 21st
    await listen(d);
    expect(d.playing()).toBe(true);
    expect(spot(d)).toEqual([0, 84_000]);
    expect(d.state()).toMatchObject({ playing: true, status: 'ready', sentence: { index: 21 } });
  });

  it('goes on at the exact moment that was heard last, when that is on the page', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(9_500);
    d.voice.pause();
    await settle();
    expect(d.state()).toMatchObject({ playing: false, sentence: { index: 22 } });
    await listen(d);
    expect(spot(d)).toEqual([0, 89_500]);
    d.voice.pause();
    await settle();
    await d.turn(1, 2000);
    await listen(d);
    expect(spot(d)).toEqual([0, 160_000]);
  });

  it('says that nothing more is spoken', async () => {
    const d = await reader(2, 5000);
    await listen(d);
    expect(d.playing()).toBe(false);
    expect(d.state().status).toBe('over');
    expect(d.stored()).toEqual({ chapter: 2, unit: 5000 });
  });

  it('says the last sentence from its start, on the page that begins inside it', async () => {
    const all = n.table.chapters;
    const last = n.sentence(n.count - 1)!;
    expect(all[last.place.chapter]).toBeDefined();
    const d = await reader(last.place.chapter, last.place.unit + 10);
    await listen(d);
    expect(d.playing()).toBe(true);
    expect(d.state().sentence?.index).toBe(last.index);
  });

  it('asks to open the book again when it was replaced since', async () => {
    const d = await reader(1, 1000);
    d.replaced({ ...textBook, epub: { fileId: 'E', modifiedTime: 't2' } } as unknown as typeof textBook);
    await listen(d);
    expect(d.playing()).toBe(false);
    expect(d.state().status).toBe('changed');
    expect(await d.voice.skip(1)).toBeNull();
    expect(d.stored()).toEqual({ chapter: 1, unit: 1000 });
  });

  it('waits two seconds for Drive at most', async () => {
    const d = voiceDevice(drive, 'a');
    d.sync.open = () => new Promise(() => {});
    await d.read();
    const played = d.voice.play();
    await pass(1900);
    expect(d.playing()).toBe(false);
    await pass(200);
    await played;
    expect(d.playing()).toBe(true);
  });

  it('is an answer to the question about another device: here', async () => {
    const a = await reader(1, 1000);
    await pass(60_000);
    a.place().asleep();
    const b = await reader(2, 2000, 'b');
    await pass(60_000);
    await a.turn(1, 1500);
    a.place().woke();
    await pass(3000);
    expect(a.placeState().bar?.kind).toBe('elsewhere');
    await listen(a);
    await pass(5000);
    a.voice.pause();
    await settle();
    expect(a.placeState().bar?.kind).not.toBe('elsewhere');
    expect(drive.record().partFileId).toBe('E!a0.mp3');
    b.close();
  });

  it('is called off by a pause while the narration is still being read', async () => {
    const d = await reader(1, 1000);
    let come!: () => void;
    d.slowly(new Promise<void>((r) => (come = r)));
    const played = d.voice.play();
    await settle();
    expect(d.state().status).toBe('getting');
    d.voice.pause();
    expect(d.state().status).toBe('ready');
    come();
    await played;
    expect(d.playing()).toBe(false);
    await d.turn(1, 1500);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1500 });
  });

  it('leaves the place with the page when the browser wants another tap', async () => {
    const d = await reader(1, 1000);
    d.player.refuse = true;
    await listen(d);
    expect(d.state()).toMatchObject({ playing: false, status: 'ready' });
    await d.turn(1, 1500);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1500 });
  });

  it('says so when the sound is not to be had', async () => {
    const d = await reader(1, 1000);
    d.player.failLoad = true;
    await listen(d);
    expect(d.state()).toMatchObject({ playing: false, status: 'sound' });
    expect(d.stored()).toEqual({ chapter: 1, unit: 1000 });
  });
});

describe('the place', () => {
  it('is the voice’s while it speaks: turned pages are none, and Drive is not asked', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    const looks = vi.spyOn(d.sync, 'open');
    await pass(10_000);
    await d.turn(2, 3000);
    d.place().woke();
    await pass(60_000);
    expect(looks).not.toHaveBeenCalled();
    d.voice.pause();
    await settle();
    expect(d.local()).toMatchObject({ partFileId: 'E!a0.mp3', partOffsetMs: expect.closeTo(150_000, 0) });
    expect(d.held()).toBeUndefined();
  });

  it('is the page’s after a pause, at what was heard', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(10_000);
    d.voice.pause();
    await settle();
    await pass(2000);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1100 });
    await d.turn(1, 1500);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1500 });
    await pass(120_000);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1500 }); // the player is silent about its own
  });

  it('stays with the voice when the reader closes, and is taken over when it opens again', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(10_000);
    const pause = vi.spyOn(d.player, 'pause');
    d.close();
    await pass(20_000);
    expect(d.playing()).toBe(true);
    await d.read();
    expect(d.state()).toMatchObject({ playing: true, sentence: { index: 27 } });
    expect(pause).not.toHaveBeenCalled();
    await d.turn(2, 0);
    d.voice.pause();
    await settle();
    expect(d.local().partOffsetMs).toBe(110_000);
  });

  it('is the player’s after the reader closed, at the page', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    d.voice.pause();
    await settle();
    await d.turn(2, 2000);
    await pass(2000);
    d.close();
    await settle();
    await d.controller.togglePlay();
    await pass(4000);
    d.player.pause();
    await settle();
    expect(d.local()).toMatchObject({ partFileId: 'E!a1.mp3', partOffsetMs: 164_000 });
  });

  it('is found again by the sentence when the paused book opens for reading', async () => {
    const d = voiceDevice(drive, 'a');
    await d.controller.openHere(textBook, entry, filed(1, 1000));
    await d.controller.togglePlay();
    await pass(9_500);
    d.player.pause();
    await settle();
    await d.read();
    await settle();
    expect(d.state()).toMatchObject({ playing: false, sentence: { index: 22 } });
    await listen(d);
    expect(spot(d)).toEqual([0, 89_500]);
  });

  it('a held page is dropped once something was heard after it', async () => {
    const d = await reader(1, 1000);
    d.net.offline = true;
    await pass(120_000);
    d.place().asleep();
    d.place().woke();
    await d.turn(1, 1500);
    expect(d.held()).toBeDefined();
    await listen(d, 2500);
    await pass(8000);
    d.voice.pause();
    await settle();
    expect(d.held()).toBeUndefined();
    expect(d.stored().unit).toBeGreaterThanOrEqual(1600);
  });

  it('a held page counts when the player opens the book', async () => {
    const d = await reader(1, 1000);
    d.net.offline = true;
    await pass(120_000);
    d.place().asleep();
    d.place().woke();
    await d.turn(1, 1500);
    d.close();
    await settle();
    await takeHeldPage(BOOK, { local: d.kv, sync: d.sync });
    expect(d.held()).toBeUndefined();
    expect(d.stored()).toEqual({ chapter: 1, unit: 1500 });
  });
});

describe('to a moment of the sound', () => {
  /** The reader goes to its page, which then shows. */
  const goes = (d: ReturnType<typeof voiceDevice>) => async (p: { chapter: number; unit: number }) => (d.look(p.chapter, p.unit), true);

  it('goes there while it speaks, and speaks on', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    expect(await d.voice.seek(1, 41_000, goes(d))).toMatchObject({ index: 110 });
    await settle();
    expect(spot(d)).toEqual([1, 41_000]);
    expect(d.playing()).toBe(true);
    expect(d.state().sentence?.index).toBe(110);
  });

  it('paused, it counts as a page read, and Play goes on there, in the middle of the sentence', async () => {
    const d = await reader(1, 1000);
    expect(await d.voice.seek(1, 41_000, goes(d))).toMatchObject({ index: 110 });
    expect(d.playing()).toBe(false);
    expect(d.state().ms).toBe(41_000);
    expect(d.stored()).toEqual({ chapter: 2, unit: 500 });
    await d.voice.seek(1, 41_500, goes(d));
    expect(d.state().ms).toBe(41_500);
    await listen(d);
    expect(spot(d)).toEqual([1, 41_500]);
    expect(d.state().ms).toBeNull();
  });

  it('paused, nothing is stored when its page can’t be shown', async () => {
    const d = await reader(1, 1000);
    expect(await d.voice.seek(1, 41_000, async () => false)).toBeNull();
    expect(d.stored()).toEqual({ chapter: 1, unit: 1000 });
  });

  it('counts right after a pause, whatever is still being stored', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(5000);
    d.voice.pause();
    await d.voice.seek(1, 41_000, goes(d));
    await pass(3000);
    expect(d.state()).toMatchObject({ sentence: { index: 110 }, ms: 41_000 });
    expect(d.stored()).toEqual({ chapter: 2, unit: 500 });
    await listen(d);
    expect(spot(d)).toEqual([1, 41_000]);
  });

  it('at the very end of the book, Play says the last sentence again', async () => {
    const d = await reader(1, 1000);
    expect(await d.voice.seek(1, 399_800, goes(d))).toMatchObject({ index: 199 });
    expect(d.state().ms).toBe(396_000);
  });

  it('with no book open, nowhere', async () => {
    const d = voiceDevice(drive, 'a');
    expect(await d.voice.seek(0, 1000, goes(d))).toBeNull();
  });

  it('nowhere, and nothing stored, when the book was replaced since', async () => {
    const d = await reader(1, 1000);
    d.replaced({ ...textBook, epub: { fileId: 'E', modifiedTime: 't2' } } as unknown as typeof textBook);
    d.unread();
    expect(await d.voice.seek(1, 41_000, goes(d))).toBeNull();
    expect(d.state().status).toBe('changed');
    expect(d.stored()).toEqual({ chapter: 1, unit: 1000 });
  });
});

describe('by the sentence', () => {
  it('goes on and back while it speaks; back in a sentence is to its start', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await d.voice.skip(1);
    expect(spot(d)).toEqual([0, 84_000]);
    expect(d.state().sentence?.index).toBe(21);
    await pass(2000);
    await d.voice.skip(-1);
    expect(spot(d)).toEqual([0, 84_000]);
    await d.voice.skip(-1);
    expect(spot(d)).toEqual([0, 80_000]);
    expect(d.playing()).toBe(true);
  });

  it('paused, it counts as a page read, and Play goes on there', async () => {
    const d = await reader(1, 1000);
    await d.voice.skip(1);
    expect(d.state().sentence?.index).toBe(20);
    await d.voice.skip(1);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1050 });
    await d.voice.skip(-1);
    await d.voice.skip(-1);
    expect(d.state().sentence?.index).toBe(19);
    expect(d.stored()).toEqual({ chapter: 1, unit: 950 });
    d.look(1, 500);
    await listen(d);
    expect(spot(d)).toEqual([0, 76_000]);
    expect(d.playing()).toBe(true);
  });

  it.each([1, 2])('changes within 50 ms at speed %i, with one timer', async (speed) => {
    const d = await reader(1, 4500);
    await listen(d);
    await d.controller.setSpeed(speed);
    const late: number[] = [];
    let last = d.state().sentence!.index;
    const stop = d.voice.state.subscribe((s) => {
      if (!s.sentence || s.sentence.index === last) return;
      last = s.sentence.index;
      const { partIndex, offsetMs } = d.controller.exactly();
      expect(partIndex).toBe(s.sentence.file);
      late.push((offsetMs - s.sentence.beginMs) / speed);
    });
    await pass(80_000 / speed + 100); // into the second file
    stop();
    expect(late.length).toBe(20);
    expect(Math.max(...late)).toBeLessThanOrEqual(50);
    d.voice.pause();
    await settle();
    const before = d.state().sentence;
    await pass(60_000);
    expect(d.state().sentence).toBe(before);
  });

  it('a speed chosen on the page counts from the next Play on, and is stored with the page', async () => {
    const d = await reader(1, 1000);
    d.voice.setSpeed(1.5);
    expect(d.state().speed).toBe(1.5);
    await d.turn(1, 1500);
    expect(d.local().speed).toBe(1.5);
    d.voice.setSpeed(2);
    await listen(d);
    expect(d.player.sources.length).toBeGreaterThan(0);
    expect(d.state().speed).toBe(2);
    expect(d.sound.rate).toBe(2);
    d.voice.pause();
    await settle();
    d.voice.setSpeed(1);
    await d.turn(1, 2000);
    expect(d.local().speed).toBe(1);
  });

  it('knows no page of a book whose reader closed', async () => {
    const d = await reader(1, PAGE);
    d.close();
    expect(d.state()).toMatchObject({ bookId: null, playing: false, sentence: null, status: 'ready' });
    await d.voice.play();
    await d.voice.skip(1);
    expect(d.playing()).toBeFalsy();
  });
});

describe('Listen while nothing is spoken', () => {
  async function toPlayer(d: Awaited<ReturnType<typeof reader>>, ms = 0): Promise<boolean> {
    const is = d.voice.ready();
    await pass(ms);
    const isReady = await is;
    if (isReady) d.close();
    await settle();
    return isReady;
  }

  it('gives the player the book at the page, paused, and stores nothing new', async () => {
    const d = await reader(1, 1000);
    const { updatedAt } = d.local();
    expect(d.controller.currentBookId).toBeNull();
    expect(await toPlayer(d)).toBe(true);
    await pass(10_000);
    expect(d.playing()).toBe(false);
    expect(d.player.state).not.toBe('playing');
    expect(spot(d)).toEqual([0, 80_000]);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1000 });
    expect(d.local().updatedAt).toBe(updatedAt);
    await d.controller.togglePlay();
    await settle();
    expect(d.playing()).toBe(true);
    expect(spot(d)).toEqual([0, 80_000]);
  });

  it('stays at the exact moment where it was paused, and goes to a page turned since', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(9_500);
    d.voice.pause();
    await settle();
    expect(await toPlayer(d)).toBe(true);
    expect(d.playing()).toBe(false);
    expect(spot(d)).toEqual([0, 89_500]);
    await d.read();
    await settle();
    await d.turn(1, 2000);
    expect(await toPlayer(d)).toBe(true);
    expect(d.playing()).toBe(false);
    expect(spot(d)).toEqual([0, 160_000]);
  });

  it('a book that was only opened: a jump in the player counts, and until then nothing does', async () => {
    const d = voiceDevice(drive, 'a');
    await d.read();
    await settle();
    expect(await toPlayer(d, 3000)).toBe(true);
    await pass(10_000);
    expect(d.playing()).toBe(false);
    expect(d.local()).toBeFalsy();
    await d.controller.seekPlace(n.placeOf(n.sentence(30)!));
    await d.controller.togglePlay();
    await settle();
    expect(d.playing()).toBe(true);
    expect(spot(d)).toEqual([0, 120_000]);
  });

  it('without a connection the page is the player’s place, and a jump there counts', async () => {
    const d = await reader(1, 1000);
    d.net.offline = true;
    d.place().woke();
    await d.turn(1, 2000);
    expect(d.held()).toBeDefined();
    expect(await toPlayer(d, 3000)).toBe(true);
    expect(d.held()).toBeUndefined();
    expect(spot(d)).toEqual([0, 160_000]);
    expect(d.stored()).toEqual({ chapter: 1, unit: 2000 });
    await d.controller.seekPlace(n.placeOf(n.sentence(30)!));
    await d.controller.togglePlay();
    await settle();
    expect(spot(d)).toEqual([0, 120_000]);
  });

  it('stays on the page when nothing more is spoken', async () => {
    const d = await reader(2, 5000);
    expect(await toPlayer(d)).toBe(false);
    expect(d.state().status).toBe('over');
  });

  it('answers no question about the place', async () => {
    const a = voiceDevice(drive, 'a', { follow: false });
    await a.read();
    await pass(1000);
    await a.turn(1, 1000);
    const b = voiceDevice(drive, 'b', { follow: false });
    await b.read();
    await pass(5000);
    await b.turn(2, 3000);
    await b.place().stayHere();
    await pass(6000);
    a.place().woke();
    await pass(3000);
    expect(a.placeState().bar?.kind).toBe('elsewhere');
    expect(await toPlayer(a, 3000)).toBe(true);
    await pass(3000);
    expect(a.playing()).toBe(false);
    expect(drive.record().deviceId).toBe('b');
    b.close();
  });
});

/** What the review of Task 5 found. */
describe('no place is lost', () => {
  /** b has read on elsewhere; a, which doesn't follow, listens on from its own page without a word on that. */
  async function parted() {
    const a = voiceDevice(drive, 'a', { follow: false });
    await a.read();
    await pass(1000);
    await a.turn(1, 1000);
    await listen(a);
    await pass(2000);
    a.net.offline = true;
    const b = voiceDevice(drive, 'b', { follow: false });
    await b.read();
    await pass(1000);
    await b.turn(2, 3000);
    await b.place().stayHere();
    await pass(6000);
    a.net.offline = false;
    return { a, b };
  }

  it('without following: "Stay here" after listening means the place that was heard', async () => {
    const { a, b } = await parted();
    a.voice.pause();
    await settle();
    await pass(5000);
    expect(a.placeState().bar?.kind).toBe('elsewhere');
    expect(a.stored()).toEqual({ chapter: 1, unit: 1100 });
    await a.place().stayHere();
    await settle();
    expect(a.stored()).toEqual({ chapter: 1, unit: 1100 });
    expect(drive.record().pendingConflict).toBeUndefined();
    b.close();
  });

  it('Play in the player says nothing after the narration’s end: the page stays the place', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    d.voice.pause();
    await settle();
    await d.turn(2, 5000);
    await pass(2000);
    d.close();
    await settle();
    const over = () => {
      let is: true | undefined;
      d.controller.state.subscribe((s) => (is = s.over))();
      return is;
    };
    expect(over()).toBe(true);
    await d.controller.togglePlay();
    await d.controller.playOpened(BOOK);
    await pass(5000);
    expect(d.playing()).toBe(false);
    expect(d.stored()).toEqual({ chapter: 2, unit: 5000 });
    // Asked for by a jump there, it speaks.
    await d.controller.seekPlace(filed(1, 1000));
    expect(over()).toBeUndefined();
    await d.controller.togglePlay();
    expect(d.playing()).toBe(true);
  });

  it.each([true, false])('the player asks about a held page and another device’s, as the page did (following: %s)', async (follow) => {
    const place = filed(1, 1500);
    const other = { ...filed(2, 2000), deviceId: 'b', deviceName: 'b', listenedAt: new Date(START - 60_000).toISOString() };
    const d = voiceDevice(drive, 'a', { follow });
    d.kv.map.set(heldKey(BOOK), { place, finished: false, at: new Date(START - 1000).toISOString(), on: null, over: other });
    const record = { bookId: BOOK, ...filed(2, 2000), speed: 1, finished: false, schemaVersion: 1, updatedAt: other.listenedAt, listenedAt: other.listenedAt, deviceId: 'b', deviceName: 'b' };
    await drive.put(`progress/${BOOK}.json`, JSON.stringify(record));
    await takeHeldPage(BOOK, { local: d.kv, sync: d.sync });
    expect(d.held()).toBeDefined();
    await d.open(entry);
    await settle();
    if (!follow) {
      const question = d.asked();
      expect(question?.kind === 'conflict' && question.entries.map((e) => e.deviceId).sort()).toEqual(['a', 'b']);
      return;
    }
    expect(d.stored()).toEqual({ chapter: 1, unit: 1500 }); // the later one, as between two devices with an audiobook
    await pass(1000);
    await d.controller.recheck();
    expect(d.asked()).toBeNull();
  });

  it('pages count when the voice stopped while the reader was opening', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    d.close();
    await pass(8000);
    await d.begin();
    d.player.pause();
    await settle();
    d.join();
    await settle();
    await d.turn(1, 2000);
    expect(d.stored()).toEqual({ chapter: 1, unit: 2000 });
  });

  it('what was heard stays when the storage fails at the pause, for a moment or longer', async () => {
    for (const fails of [1, 100]) {
      const d = await reader(1, 1000, `d${fails}`);
      await listen(d);
      await pass(8000);
      const { save } = d.sync;
      let left = fails;
      d.sync.save = (p) => (left-- > 0 ? Promise.reject(new Error('full')) : save.call(d.sync, p));
      d.voice.pause();
      await pass(1500);
      left = 0;
      await pass(70_000);
      expect(d.stored()).toEqual({ chapter: 1, unit: 1100 });
      d.close();
      drive = new Drive();
    }
  });

  it('a page turned while the sound was loading counts when none came', async () => {
    const d = await reader(1, 1000);
    let fail!: () => void;
    d.player.play = () => new Promise((_, no) => (fail = () => no(new Error('no sound'))));
    const played = d.voice.play();
    await pass(3000);
    await d.turn(1, 2000);
    fail();
    await played;
    await settle();
    expect(d.state().status).toBe('sound');
    expect(d.stored()).toEqual({ chapter: 1, unit: 2000 });
  });

  it('nor when the book is closed before the sound came, or failed', async () => {
    const d = await reader(1, 1000);
    d.player.play = () => new Promise(() => {});
    void d.voice.play();
    await pass(3000);
    await d.turn(1, 2000);
    d.close();
    await pass(1000);
    expect(d.stored()).toEqual({ chapter: 1, unit: 2000 });
    expect(d.held()?.place).toMatchObject(filed(1, 2000));
  });

  it('such a page is gone from the disk once something is spoken', async () => {
    const d = await reader(1, 1000);
    const { play } = d.player;
    let come!: () => void;
    d.player.play = async () => {
      await new Promise<void>((r) => (come = r));
      await play();
    };
    const played = d.voice.play();
    await pass(3000);
    await d.turn(1, 2000);
    expect(d.held()).toBeDefined();
    come();
    await played;
    await settle();
    expect(d.held()).toBeUndefined();
    await pass(8000);
    d.voice.pause();
    await settle();
    expect(d.stored()).toEqual({ chapter: 1, unit: 1100 });
  });

  it('a page turned right after a pause counts, though the voice’s place is still being stored', async () => {
    for (const closes of [false, true]) {
      const d = await reader(1, 1000, `d${closes}`);
      await listen(d);
      await pass(8000);
      const { set } = d.kv;
      d.kv.set = async (key: string, v: unknown) => {
        if (key.startsWith('progress/')) await new Promise((r) => setTimeout(r, 300));
        await set.call(d.kv, key, v);
      };
      d.voice.pause();
      await pass(20);
      await d.turn(1, 2000);
      if (closes) d.close();
      await pass(5000);
      expect(d.stored()).toEqual({ chapter: 1, unit: 2000 });
      d.close();
      drive = new Drive();
    }
  });

  it('what was heard counts when it couldn’t be stored before the reader opened', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    d.close();
    await pass(8000);
    const { save } = d.sync;
    let fails = true;
    d.sync.save = (p) => (fails ? Promise.reject(new Error('full')) : save.call(d.sync, p));
    d.player.pause();
    await pass(100);
    await d.read();
    await pass(2000);
    fails = false;
    await pass(70_000);
    expect(d.stored()).toEqual({ chapter: 1, unit: 1100 });
    expect(d.page()).toEqual({ chapter: 1, unit: 1000 });
  });

  it('Play on headphones goes on where it stopped, when other pages were only looked at while it spoke', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(8000);
    await d.turn(2, 500);
    d.voice.pause();
    await settle();
    await d.controller.togglePlay();
    await pass(100);
    expect(spot(d)[1]).toBeGreaterThanOrEqual(88_000);
    expect(spot(d)[1]).toBeLessThan(89_000);
    d.voice.pause();
    await settle();
    await d.turn(1, 2000); // read, not looked at
    await d.controller.togglePlay();
    await pass(100);
    expect(spot(d)[1]).toBeGreaterThanOrEqual(160_000);
  });

  it('but not when pages were turned since, or Bard went to another device’s page', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(8000);
    await d.turn(2, 0);
    d.voice.pause();
    await settle();
    await d.turn(2, 500);
    await d.turn(2, 0); // the page that was looked at when it stopped, now read
    await d.controller.togglePlay();
    await pass(100);
    expect(spot(d)[0]).toBe(1);
    d.voice.pause();
    await settle();
    await pass(60_000);
    d.place().asleep();

    const b = await reader(2, 3000, 'b');
    await pass(60_000);
    await b.turn(2, 3500);
    await pass(60_000);
    d.place().woke();
    const played = d.controller.togglePlay();
    await pass(4000);
    await played;
    expect(d.page()).toEqual({ chapter: 2, unit: 3500 });
    expect(d.state().sentence!.place.unit).toBeGreaterThanOrEqual(3500);
    b.close();
  });

  it('Play on the page doesn’t follow another device', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    d.voice.pause();
    await settle();
    const toggle = vi.spyOn(d.controller, 'togglePlay');
    await pass(10 * 60_000);
    await listen(d);
    expect(toggle).toHaveBeenLastCalledWith(true, true);
  });

  it('the page keeps the place when the player can’t get there, and Play opens the book anew after the reader', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    d.voice.pause();
    await settle();
    await d.turn(1, 2000);
    const { seek } = d.player;
    d.player.seek = () => Promise.reject(new Error('no'));
    await listen(d);
    expect(d.playing()).toBe(false);
    expect(d.controller.isParked).toBe(true);
    await d.turn(1, 2500);
    expect(d.stored()).toEqual({ chapter: 1, unit: 2500 });
    await pass(2000);
    d.close();
    await settle();
    expect(d.controller.isParked).toBe(true);
    d.player.seek = seek;
    expect(d.stored()).toEqual({ chapter: 1, unit: 2500 });
  });

  it('a tap on another book isn’t called off by the voice that it stops', async () => {
    const d = await reader(1, 1000);
    await listen(d);
    await pass(5000);
    const opened = d.controller.open({ id: 'other', title: 'other' } as typeof textBook, { ...entry, bookId: 'other' });
    await pass(100);
    expect((await opened).kind).not.toBe('superseded');
    expect(d.controller.currentBookId).toBe('other');
  });
});
