/**
 * Plan 1.6.1: random lives of 2 or 3 devices that share a book, while its
 * folder changes, lengths are guessed or real, and connections come and go. At
 * the end every device stands where the newest listening was. `SIM_RUNS` and
 * `SIM_SEED` run more of them; a failure names its seed.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../../src/core/library/index';
import { listenedAtOf, type ProgressRecord } from '../../../src/core/sync/records';
import { BOOK, Drive, Kv, MIN, at, device, settle } from './placeDevices';

const RUNS = Number(process.env.SIM_RUNS ?? 200);
const SEED = Number(process.env.SIM_SEED ?? 1);
const STEPS = 40;

/** mulberry32 */
function random(seed: number) {
  let a = seed * 0x9e3779b1;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (p: number) => next() < p, int: (n: number) => Math.floor(next() * n), of: <T>(list: T[]) => list[Math.floor(next() * list.length)]! };
}

type Entry = { partFileId: string; partOffsetMs: number; at: number };
const entriesOf = (r: ProgressRecord): Entry[] =>
  [{ ...r, listenedAt: listenedAtOf(r) }, ...(r.pendingConflict ?? [])].map((e) => ({
    partFileId: e.partFileId,
    partOffsetMs: e.partOffsetMs,
    at: Date.parse(e.listenedAt),
  }));
const newest = (list: Entry[]) => list.reduce((a, b) => (b.at > a.at ? b : a));

async function live(seed: number): Promise<void> {
  vi.clearAllTimers(); // of the life before
  at(0);
  const r = random(seed);
  const drive = new Drive();
  const lengths = new Map<string, number>();
  let made = 0;
  let now = 0;
  const add = () => {
    const id = `f${++made}`;
    lengths.set(id, (20 + r.int(60)) * MIN);
    return id;
  };
  const folder = [add(), add(), add()];
  const log: string[] = [];
  const heard = new Set<string>(); // every place where somebody stopped
  let last: Entry | null = null;

  const entry = (ids: string[], guessed: boolean): IndexEntry => {
    const parts = ids.map((fileId) => ({ fileId, durationMs: Math.round(lengths.get(fileId)! * (guessed ? r.of([0.5, 0.8, 1.5, 2]) : 1)) }));
    let startMs = 0;
    const chapters = parts.map((p) => ({ title: p.fileId, startMs: (startMs += p.durationMs) - p.durationMs }));
    return { bookId: BOOK, partsKey: ids.join(), meta: { title: BOOK }, parts, chapters, ...(guessed ? { unread: true, durationEstimated: true } : {}) };
  };

  // What a device uploads never goes back behind what Drive had. Kept here, as sync takes an error for a lost connection.
  const wrong: string[] = [];
  const put = drive.put;
  drive.put = async (name, text) => {
    const before = drive.files.get(name);
    if (before) {
      const [was, is] = [before.text, text].map((t) => newest(entriesOf(JSON.parse(t) as ProgressRecord))) as [Entry, Entry];
      const same = is.partFileId === was.partFileId && Math.abs(is.partOffsetMs - was.partOffsetMs) <= 30_000;
      if (is.at < was.at && !same) wrong.push(`an upload dropped the newest place, ${was.partFileId}@${was.partOffsetMs / MIN}`);
    }
    for (const e of entriesOf(JSON.parse(text) as ProgressRecord))
      if (e.partOffsetMs !== 0 && !heard.has(`${e.partFileId}@${e.partOffsetMs}`)) wrong.push(`nobody stopped at ${e.partFileId}@${e.partOffsetMs / MIN}`);
    return put(name, text);
  };

  const start = (id: string, kv = new Kv()) => ({
    id,
    kv,
    known: [...folder],
    d: device(drive, id, { kv, lookAgain: async () => entry(folder, r.chance(0.1)) }),
  });
  type Sim = ReturnType<typeof start>;
  const devices = Array.from({ length: 2 + r.int(2) }, (_, i) => start(`d${i}`));

  const relaunch = async (s: Sim, offline: boolean, fresh: boolean) => {
    const next = start(s.id, s.kv);
    next.known = fresh && !offline ? [...folder] : s.known;
    next.d.net.offline = offline;
    Object.assign(s, next);
    if (offline) s.d.controller['lookAgain' as never] = (async () => null) as never;
    await s.d.open(entry(s.known, offline ? r.chance(0.5) : r.chance(0.2)));
    await settle();
  };

  const listen = async (s: Sim) => {
    const { d } = s;
    if (!d.player.sources.length || d.state().awaitingDecision) return;
    const from = { part: d.player.part, ms: d.player.ms };
    await d.controller.togglePlay();
    await settle();
    if (d.player.state !== 'playing') return;
    let { part, ms } = d.player;
    const length = () => lengths.get(d.player.sources[part]!.fileId)!;
    ms = Math.min(ms, length() - MIN) + (2 + r.int(30)) * MIN;
    while (ms >= length() - 1_000) {
      if (part === d.player.sources.length - 1) ms = length() - MIN - r.int(9_000);
      else [ms, part] = [Math.max(MIN, ms - length()), part + 1];
    }
    now += 1 + r.int(30);
    at(now);
    const partFileId = d.player.sources[part]!.fileId;
    if (part === from.part && Math.abs(ms - from.ms) < 1) ms += 1_000; // sound always moves on
    ms = (ms / MIN) * MIN; // as `hear` rounds it
    heard.add(`${partFileId}@${ms}`);
    last = { partFileId, partOffsetMs: ms, at: Date.now() };
    d.player.hear(part, ms / MIN);
    expect(d.player.ms).toBe(ms);
    d.player.pause();
    await settle();
    log.push(`${s.id} heard ${partFileId}@${ms / MIN}`);
  };

  try {
    for (const s of devices) await relaunch(s, false, true);
    for (let i = 0; i < STEPS; i++) {
      now += r.of([0, 1, 5, 60, 600]);
      at(now);
      const s = r.of(devices);
      const what = r.int(10);
      if (what < 4) await listen(s);
      else if (what < 6) {
        const offline = r.chance(0.3);
        log.push(`${s.id} starts${offline ? ' offline' : ''}`);
        await relaunch(s, offline, r.chance(0.6));
      } else if (what === 6) {
        s.d.net.offline = !s.d.net.offline;
        if (!s.d.net.offline) await s.d.sync.flush();
        log.push(`${s.id} ${s.d.net.offline ? 'offline' : 'online'}`);
      } else if (what === 7) {
        log.push(`${s.id} comes back`);
        await s.d.controller.recheck();
      } else if (what === 8) {
        s.d.controller.setSpeed(r.of([1, 1.5, 2]));
        await s.d.controller.saveIfChanged();
        log.push(`${s.id} speed`);
      } else {
        const change = r.int(3);
        if (change === 0) folder.splice(r.int(folder.length + 1), 0, add());
        else if (change === 1 && folder.length > 2) folder.splice(r.int(folder.length), 1);
        else folder.push(folder.splice(r.int(folder.length), 1)[0]!);
        log.push(`folder ${folder.join()}`);
      }
      await settle();
      expect(wrong).toEqual([]);
    }

    for (const s of devices) {
      s.d.net.offline = false;
      await s.d.sync.flush();
      await settle();
    }
    for (const s of devices) {
      now += 1;
      at(now);
      await relaunch(s, false, true);
      expect(wrong).toEqual([]);
      const place = last as Entry | null;
      if (!place || !folder.includes(place.partFileId)) continue;
      const { player } = s.d;
      expect(player.sources[player.part]!.fileId, `${s.id}: file`).toBe(place.partFileId);
      expect(Math.abs(player.ms - place.partOffsetMs), `${s.id}: time in the file`).toBeLessThanOrEqual(30_000);
    }
  } catch (err) {
    throw new Error(`seed ${seed}: ${(err as Error).message}\n${log.join('\n')}`);
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it(`every device ends where the newest listening was (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed);
});
