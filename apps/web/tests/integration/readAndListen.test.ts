/**
 * Plan 4.3 Task 5: two devices read and listen to one book in every order. No place is lost, and none is stored that
 * nobody was at.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { toTextPlace, type TextPlace } from '../../src/core/reading/units';
import type { FilePlace } from '../../src/core/sync/place';
import { Drive, START } from '../core/player/placeDevices';
import { n, PAGE, voiceDevice } from '../app/voiceDevice';

const SENTENCE = 50;
const SECOND = 1000;
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers({ now: START }));
afterEach(() => void vi.useRealTimers());

function random(seed: number): (below: number) => number {
  let a = seed * 0x9e3779b9;
  return (below) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** All of the book as one line. */
const line = ({ chapter, unit }: TextPlace): number => chapter * 100_000 + unit;
const lineOf = (p: FilePlace): number => line(toTextPlace(p, 'E', n.table.chapters));

type Device = ReturnType<typeof voiceDevice>;

/** What somebody was at: pages that were turned to, and stretches that were heard. */
class Reached {
  readonly spans: Array<[number, number]> = [];
  add(from: number, to = from): void {
    this.spans.push([from, to]);
  }
  has(at: number): boolean {
    return this.spans.some(([from, to]) => at >= from - SENTENCE && at <= to + SENTENCE);
  }
}

const heardNow = (d: Device): number => {
  const { partIndex, offsetMs } = d.controller.exactly();
  return line(n.at(partIndex, offsetMs)!.place);
};

async function story(seed: number, follow: boolean): Promise<void> {
  vi.setSystemTime(START);
  const drive = new Drive();
  const pair = [voiceDevice(drive, 'Boox', { follow }), voiceDevice(drive, 'Phone', { follow })];
  const pick = random(seed);
  const reached = new Reached();
  // Every change of what sounds, also between two looks below: a question can end it at any moment.
  for (const d of pair) {
    d.controller.state.subscribe((s) => {
      const at = s.playing && n.at(d.player.part, d.player.ms);
      if (at) reached.add(line(at.place));
    });
  }
  const log: string[] = [];
  const tale = (): string => `seed ${seed}: ${log.join(' ')}`;
  /** Lets things happen, and notes what sounds meanwhile. */
  const wait = async (ms: number): Promise<void> => {
    for (let left = ms; left >= 0; left -= 3 * SECOND) {
      for (const d of pair) if (d.playing()) reached.add(heardNow(d));
      await pass(Math.min(left, 3 * SECOND));
    }
    for (const d of pair) if (d.playing()) reached.add(heardNow(d));
  };
  for (let step = 0; step < 30; step++) {
    const who = pick(2);
    const d = pair[who]!;
    const what = pick(12);
    log.push(`${d.sync.deviceId}:${what}`);
    /** Where this device has just been, by its owner's doing. */
    let mine: number | null = null;
    const spoke = d.playing();
    if (!d.isOpen() && what < 9) {
      if (what < 6) await d.read();
      else if (spoke) {
        reached.add(heardNow(d));
        mine = heardNow(d);
        await d.controller.pausePlaying();
      }
    } else if (what < 3) {
      const to = { chapter: 1 + pick(2), unit: pick(9) * PAGE };
      await d.turn(to.chapter, to.unit);
      if (!spoke) reached.add((mine = line(to)));
    } else if (what === 3) d.look(1 + pick(2), pick(9) * PAGE);
    else if (what < 6) {
      if (spoke) {
        mine = heardNow(d);
        reached.add(mine);
        d.voice.pause();
      } else if (pick(3) === 0) {
        // Listen, with nothing spoken: the player stands there, and nobody reached anything.
        const ready = d.voice.ready();
        await pass(2500);
        log.push('ready');
        if (await ready) d.close();
        await pass(0);
        expect(d.playing(), tale()).toBeFalsy();
      } else {
        const played = d.voice.play();
        await pass(2500);
        await played;
        if (d.playing()) reached.add(heardNow(d) - 2 * SENTENCE, heardNow(d));
      }
    } else if (what === 6) {
      const skipped = d.voice.skip(pick(3) ? 1 : -1);
      await pass(0);
      const to = await skipped;
      if (d.playing()) reached.add(heardNow(d));
      else if (to) reached.add((mine = line(to.place)));
    } else if (what === 7) {
      d.close();
      await pass(0);
    } else if (what === 8) {
      const p = pick(2) ? d.place().goThere() : d.place().stayHere();
      await pass(100);
      await p;
    } else if (what === 9) d.net.offline = !d.net.offline;
    else if (what === 10) {
      if (d.isOpen()) d.place().woke();
      else await d.controller.recheck();
    } else if (!d.isOpen()) {
      // Play on the mini player or the lock screen, and sometimes a jump there first.
      if (!spoke && d.controller.currentBookId && !d.controller.isParked && !d.asked() && pick(3) === 0) {
        await d.controller.seekPlace(n.placeOf(n.sentence(pick(n.count))!));
        reached.add((mine = heardNow(d)));
      }
      const played = d.controller.togglePlay();
      await pass(2500);
      await played;
      if (d.playing()) reached.add(heardNow(d) - 2 * SENTENCE, heardNow(d));
    }
    await pass(0);
    // Read on elsewhere meanwhile: whoever stays here keeps this place. The answer comes at once, or some time later.
    if (mine !== null && !d.playing() && d.isOpen() && d.placeState().bar?.kind === 'elsewhere') {
      if (pick(2)) mine = null;
      else {
        log.push('stay');
        await d.place().stayHere();
      }
    }
    if (mine !== null && !d.playing()) {
      const stored = line(d.stored());
      // Read on elsewhere since the question: then both places are kept, and it is asked anew.
      const all = [stored, ...(d.local()?.pendingConflict ?? []).map((e) => lineOf(e as FilePlace))];
      expect(all.some((p) => Math.abs(p - mine) <= SENTENCE), `${tale()} stored ${all.join()}, was at ${mine}`).toBe(true);
    }
    await wait([0, 5 * SECOND, 20 * SECOND, 60 * SECOND][pick(4)]!);
    for (const r of [drive.files.size ? drive.record() : null, ...pair.map((p) => p.local())]) {
      if (r) expect(reached.has(lineOf(r)), `${tale()} ${JSON.stringify(r)}`).toBe(true);
    }
  }
  // All is quiet, both are connected, and every question is answered with "Go there": they agree.
  for (const d of pair) {
    d.net.offline = false;
    if (d.playing()) await d.controller.pausePlaying();
  }
  await pass(5 * SECOND);
  for (const d of pair) if (!d.isOpen()) await d.read();
  for (let round = 0; round < 3; round++) {
    for (const d of pair) {
      d.place().woke();
      await pass(20 * SECOND);
      if (d.placeState().bar?.kind === 'elsewhere') await Promise.all([d.place().goThere(), pass(5 * SECOND)]);
      await pass(10 * SECOND);
    }
  }
  if (drive.files.size) {
    const end = lineOf(drive.record());
    expect(drive.record().pendingConflict, tale()).toBeUndefined();
    for (const d of pair) {
      expect(d.held(), tale()).toBeUndefined();
      expect(Math.abs(line(d.stored()) - end), `${tale()} ${line(d.stored())} and ${end}`).toBeLessThanOrEqual(SENTENCE);
    }
  }
  for (const d of pair) {
    d.close();
    d.voice.stop();
  }
  await pass(1000);
  vi.clearAllTimers();
}


test.each(Array.from({ length: 20 }, (_, i) => i))('1,000 random stories, following and not, part %i', async (part) => {
  const bad: string[] = [];
  for (let seed = part * 50; seed < (part + 1) * 50; seed++) {
    await story(seed, seed % 2 === 0).catch((err: Error) => bad.push(err.message.slice(0, 700)));
    vi.clearAllTimers();
  }
  expect(bad.length, `${bad.length} of 50\n${bad.slice(0, 2).join('\n\n')}`).toBe(0);
}, 60_000);
