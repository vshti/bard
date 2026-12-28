/**
 * Plan 1.6.1: random lives of 2 or 3 devices that share a book, while its
 * folder changes, lengths are guessed or real, and connections come and go. At
 * the end every device stands where the newest listening was. `SIM_RUNS` and
 * `SIM_SEED` run more of them; a failure names its seed.
 *
 * Plan 3.1: in the second kind of life the first device is the Android phone.
 * Off screen a stand-in for the native part owns the place. Bard can be killed
 * between every two steps of handing over, saving, sending, giving back and
 * acknowledging, and an upload can hang and land after a native write. What it
 * gives back can come at any moment of a look. After every step the last place
 * listened to on the phone must still be somewhere.
 *
 * In both kinds an upload can hang while the user answers, looks again and plays
 * on; it ends later, or never. Answers go through the app's own functions. A
 * device that was the last one listened to stands where that was, whatever ends
 * late.
 *
 * Some lives ask instead of following. Some are the phone's alone: there the
 * finished mark must end as it was last set, which between devices has rules of
 * its own.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { IndexEntry } from '../../../src/core/library/index';
import { samePlace } from '../../../src/core/sync/place';
import { listenedAtOf, type ProgressRecord } from '../../../src/core/sync/records';
import type { AppDataStore } from '../../../src/core/sync/syncEngine';
import type { Handoff, KeptPlace, NativeReturn } from '../../../src/platform/capacitor/bridge';
import { attempt } from '../sync/nativePart';
import { BOOK, Drive, Kv, MIN, PROGRESS, START, at, device, settle } from './placeDevices';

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
const recordsIn = (text: string | undefined): Entry[] => (text ? entriesOf(JSON.parse(text) as ProgressRecord) : []);
const newest = (list: Entry[]) => list.reduce((a, b) => (b.at > a.at ? b : a));

async function live(seed: number, withPhone = false): Promise<void> {
  vi.clearAllTimers(); // of the life before
  at(0);
  const r = random(seed);
  const follow = r.chance(0.7);
  /** Only the phone is used. */
  const alone = withPhone && r.chance(0.25);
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
  /** What the other devices listened to. */
  const theirs: Entry[] = [];
  let last: Entry | null = null;
  let lastOn = '';
  /** Whether the player of `lastOn` must stand there: nobody has opened or answered anything on it since. */
  let stands = false;
  /** The last place listened to on the phone, until it was offered as Undo there, or answered by somebody. */
  let ours: Entry | null = null;
  /** The finished mark last set in a life of the phone alone; null: not to be told. */
  let flag: boolean | null = false;
  /** Whether every device must show the mark Drive has. A question can hold one back; so can a late upload, see below. */
  let flagsAgree = follow;
  /** Per device: when its last answer was given, and the places it was asked about. */
  const answers = new Map<string, { at: number; shown: Entry[] }>();
  /** An upload of a process that is gone landed: a later one can't know of it, nor delete it after Forget. */
  let orphan = false;

  /** 30 s or less apart, by the real lengths. */
  const same = (a: Entry, b: Entry) => {
    const book = { parts: folder.map((fileId) => ({ fileId, durationMs: lengths.get(fileId)! })), read: true };
    return samePlace({ ...a, bookPositionMs: 0 }, { ...b, bookPositionMs: 0 }, book);
  };
  const entry = (ids: string[], guessed: boolean): IndexEntry => {
    const parts = ids.map((fileId) => ({ fileId, durationMs: Math.round(lengths.get(fileId)! * (guessed ? r.of([0.5, 0.8, 1.5, 2]) : 1)) }));
    let startMs = 0;
    const chapters = parts.map((p) => ({ title: p.fileId, startMs: (startMs += p.durationMs) - p.durationMs }));
    return { bookId: BOOK, partsKey: ids.join(), meta: { title: BOOK }, parts, chapters, ...(guessed ? { unread: true, durationEstimated: true } : {}) };
  };

  // What a device uploads never goes back behind what Drive had. Kept here, as sync takes an error for a lost connection.
  const wrong: string[] = [];
  const put = drive.put;
  /** The phone's own upload is late: Drive can't refuse it, so its newer place must go again. */
  let late = false;
  drive.put = async (name, text) => {
    const before = drive.files.get(name);
    if (before && !late && last) {
      const [was, is] = [before.text, text].map((t) => newest(recordsIn(t))) as [Entry, Entry];
      if (is.at < was.at && !same(is, was)) wrong.push(`an upload dropped the newest place, ${was.partFileId}@${was.partOffsetMs / MIN}`);
    }
    // Another device that had it before its eyes, and answered.
    const { deviceId } = JSON.parse(text) as ProgressRecord;
    // An answer never goes over a place it was not asked about, whatever is newer.
    const answered = answers.get(deviceId);
    if (before && !late && answered?.at === recordsIn(text)[0]!.at && drive.record().deviceId !== deviceId) {
      const lost = recordsIn(before.text).find((e) => ![...answered.shown, ...recordsIn(text)].some((x) => same(x, e)));
      if (lost) wrong.push(`the answer of ${deviceId} went over ${lost.partFileId}@${lost.partOffsetMs / MIN}, which it was not asked about`);
    }
    const held = (t: string) => recordsIn(t).some((e) => ours && same(e, ours));
    if (before && deviceId !== 'd0' && held(before.text) && !held(text)) ours = null;
    for (const e of recordsIn(text))
      if (e.partOffsetMs !== 0 && !heard.has(`${e.partFileId}@${e.partOffsetMs}`)) wrong.push(`nobody stopped at ${e.partFileId}@${e.partOffsetMs / MIN}`);
    if (process.env.SIM_SHOW) log.push(`  put ${text}`);
    return put(name, text);
  };

  /** Processes that are gone. */
  const ended = new Set<unknown>();
  /** What is on its way in it changes nothing on the device any more. */
  const end = (s: Sim) => {
    ended.add(s.d);
    s.d.net.offline = true;
    const kv = new Kv();
    for (const [k, v] of s.kv.map) kv.map.set(k, structuredClone(v));
    s.kv = kv;
  };

  /** Uploads of a device. One that hangs lands later, also when Bard is gone, or never. */
  const uploadsOf = (id: string, current: () => unknown, sending: () => void = () => {}) => {
    let hangs = false;
    let held: Array<(lands: boolean) => Promise<void>> = [];
    const store: AppDataStore = {
      get: drive.get,
      del: drive.del,
      list: drive.list,
      put: (name, text) => {
        sending();
        if (!hangs) return drive.put(name, text);
        return new Promise((resolve, reject) => {
          const others = () => (drive.files.has(name) && (drive.record().deviceId !== id || drive.record().pendingConflict) ? drive.files.get(name)!.version : null);
          const before = others();
          const from = current();
          held.push(async (lands) => {
            // Over another device's newer record it would be the gap known since Plan 1.5 (N2).
            if (!lands || others() !== before) return reject(new TypeError('Failed to fetch'));
            // Drive can't refuse an old mark either. At the same place nothing sends the newer one again (N2, as on the web).
            const [was, is] = [drive.files.get(name)?.text, text].map((t) => t && (JSON.parse(t) as ProgressRecord).finished);
            if (was !== is || is !== flag) [flag, flagsAgree] = [null, false];
            if (ended.has(from)) orphan = true;
            late = true;
            const sent = drive.put(name, text);
            late = false;
            resolve(await sent);
            log.push(`late upload of ${id} lands`);
          });
        });
      },
    };
    return {
      store,
      hang: () => void (hangs = true),
      held: () => held.length,
      async release(lands: boolean) {
        hangs = false;
        while (held.length) {
          const all = held;
          held = [];
          for (const over of all) await over(lands);
          await settle();
        }
      },
    };
  };

  const start = (id: string, kv = new Kv(), store: AppDataStore = drive) => {
    const d = device(store, id, { follow, kv, lookAgain: async () => entry(folder, r.chance(0.1)) });
    if (process.env.SIM_SHOW) {
      const text = (e: { partFileId: string; partOffsetMs: number }) => `${e.partFileId}@${e.partOffsetMs / MIN}`;
      d.controller.decision.subscribe((q) => log.push(`  ${id} is asked ${!q ? 'nothing' : q.kind === 'conflict' ? q.entries.map(text).join() : [q.local, q.remote].map((e) => e && text(e)).join()}`));
      d.controller.moved.subscribe((m) => log.push(`  ${id} bar ${m ? `to ${m.toMs / MIN} of the book, back to ${m.previous && text(m.previous)}` : 'closed'}`));
    }
    // Play goes back a little, and a look under way saves that.
    const play = d.player.play.bind(d.player);
    d.player.play = () => {
      heard.add(`${d.player.sources[d.player.part]!.fileId}@${d.player.ms}`);
      return play();
    };
    // Offered as Undo: what comes of it is the user's choice.
    if (id === 'd0') d.controller.moved.subscribe((m) => m?.previous && ours && same({ ...m.previous, at: 0 }, ours) && (ours = null));
    return { id, kv, known: [...folder], d };
  };
  type Sim = ReturnType<typeof start>;
  const devices: Sim[] = [];
  const uploads = Array.from({ length: 2 + r.int(2) }, (_, i) =>
    uploadsOf(`d${i}`, () => devices[i]!.d, () => i === 0 && phone?.sending()),
  );
  const uploadsBy = (s: Sim) => uploads[devices.indexOf(s)]!;
  let phone: ReturnType<typeof phoneOf> | null = null;
  uploads.forEach(({ store }, i) => devices.push(start(`d${i}`, new Kv(), store)));

  /** As far as it goes: an upload that hangs is not waited for. */
  const flush = async (s: Sim) => {
    void s.d.sync.flush();
    await settle();
  };

  const relaunch = async (s: Sim, offline: boolean, fresh: boolean) => {
    if (s.id === lastOn) stands = false;
    if (phone && s === devices[0]) phone.kill();
    else end(s);
    const next = start(s.id, s.kv, uploadsBy(s).store);
    next.known = fresh && !offline ? [...folder] : s.known;
    next.d.net.offline = offline;
    Object.assign(s, next);
    if (s === devices[0]) phone?.guard();
    if (offline) s.d.controller['lookAgain' as never] = (async () => null) as never;
    await s.d.open(entry(s.known, offline ? r.chance(0.5) : r.chance(0.2)));
    await settle();
  };

  /** Timers ran: the clock never goes back. */
  const later = () => (now = Math.max(now, Math.ceil((Date.now() - START) / MIN)));

  /** Where somebody stops who plays on from here. `from`: the place before Play, which can jump back a little. */
  const further = (files: string[], here: { part: number; ms: number }, from = here) => {
    let { part, ms } = here;
    const length = () => lengths.get(files[part]!)!;
    ms = Math.min(ms, length() - MIN) + (2 + r.int(30)) * MIN;
    while (ms >= length() - 1_000) {
      if (part === files.length - 1) ms = length() - MIN - r.int(9_000);
      else [ms, part] = [Math.max(MIN, ms - length()), part + 1];
    }
    now += 1 + r.int(30);
    at(now);
    if (part === from.part && Math.abs(ms - from.ms) < 1) ms += 1_000; // sound always moves on
    ms = (ms / MIN) * MIN; // as `hear` rounds it
    while (heard.has(`${files[part]}@${ms}`)) ms = ((ms - 1_000) / MIN) * MIN; // to the millisecond is never the same twice
    return { part, ms };
  };
  /** Somebody stopped here just now. */
  const stopped = (id: string, partFileId: string, partOffsetMs: number) => {
    heard.add(`${partFileId}@${partOffsetMs}`);
    last = { partFileId, partOffsetMs, at: Date.now() };
    lastOn = id;
    if (id === 'd0') ours = last;
    else theirs.push(last);
  };

  /** The user's own choice counts as listening from the moment it is stored; its upload can hang. */
  const chosen = async (s: Sim, choosing: Promise<unknown>) => {
    let failed: unknown;
    choosing.catch((err: unknown) => (failed = err));
    await settle();
    if (failed) throw failed;
    // Among the other places, if Drive had moved on.
    const local = s.d.local();
    const mine = local && [{ ...local, listenedAt: listenedAtOf(local) }, ...(local.pendingConflict ?? [])].find((e) => e.deviceId === s.id && Date.parse(e.listenedAt) === Date.now());
    if (mine) stopped(s.id, mine.partFileId, mine.partOffsetMs);
    stands = false;
  };

  /** Looks once more, or not; the audio may not load just then, and following on asks. */
  const look = async (s: Sim, turns: number) => {
    s.d.player.failLoad = r.chance(0.2);
    void s.d.controller.recheck();
    if (r.chance(0.3)) void s.d.controller.recheck();
    for (let i = r.int(turns); i > 0; i--) await Promise.resolve();
  };

  /** A device that was listened to last is still there, and ready to go on. */
  const standing = () => {
    const s = devices.find((x) => x.id === lastOn);
    if (!s || !stands || !last || s.d.state().awaitingDecision) return;
    const { part, ms, sources } = s.d.player;
    const here = { partFileId: sources[part]!.fileId, partOffsetMs: ms, at: 0 };
    if (!same(here, last)) wrong.push(`${s.id} jumped from ${last.partFileId}@${last.partOffsetMs / MIN} to ${here.partFileId}@${ms / MIN}`);
  };

  /** Answers the question on screen, as `ConflictHost` does. */
  const answer = async (s: Sim) => {
    const { asked } = s.d;
    const q = asked()!;
    const places = q.kind === 'conflict' ? [...q.entries, ...(q.ownLatest ? [q.ownLatest] : [])] : [q.remote, ...(q.local ? [q.local] : [])];
    const hidden = withPhone && s.id === 'd0' && ours && !places.some((e) => same({ ...e, at: 0 }, ours!)) ? ours : null;
    answers.set(s.id, { at: Date.now(), shown: places.map((e) => ({ ...e, at: 0 })) });
    await s.d.answer(q.kind === 'conflict' ? r.of(q.entries) : r.chance(0.5) ? q.local : q.remote);
    const now = s.d.local();
    if (hidden && !asked() && !same({ ...now, at: 0 }, hidden)) wrong.push(`an answer was taken, though ${hidden.partFileId}@${hidden.partOffsetMs / MIN} was not among the places shown`);
    if (!asked() && s.id === 'd0') ours = null; // chosen away, or it is listening from now on
    log.push(`${s.id} answers${asked() ? ', and is asked again' : ''}`);
  };

  const listen = async (s: Sim) => {
    const { d } = s;
    if (r.chance(0.2)) uploadsBy(s).hang();
    if (r.chance(0.3)) await look(s, 60);
    d.player.failLoad = false;
    // Refused, it is asked again: another tap, still without opening the book.
    for (let taps = 1 + r.int(3); taps > 0 && d.asked(); taps--) {
      now += 1; // later than what was asked about
      at(now);
      await chosen(s, answer(s));
      if (r.chance(0.3)) await look(s, 60);
      await settle();
      d.player.failLoad = false;
    }
    if (!d.player.sources.length || d.state().awaitingDecision) return;
    const undo = d.moved()?.previous;
    if (undo && r.chance(0.2)) {
      now += 1;
      at(now);
      if (flag) flag = null; // back from the end of the book, it may go back to not finished too
      await chosen(s, d.controller.undoMove());
      log.push(`${s.id} goes back to ${undo.partFileId}@${undo.partOffsetMs / MIN}`);
      if (d.state().awaitingDecision) return;
    }
    const from = { part: d.player.part, ms: d.player.ms };
    await d.controller.togglePlay();
    await settle();
    if (d.player.state !== 'playing') return;
    const { part, ms } = further(d.player.sources.map((x) => x.fileId), { part: d.player.part, ms: d.player.ms }, from);
    stopped(s.id, d.player.sources[part]!.fileId, ms);
    stands = true;
    d.player.hear(part, ms / MIN);
    expect(d.player.ms).toBe(ms);
    d.player.pause();
    await settle();
    log.push(`${s.id} heard ${d.player.sources[part]!.fileId}@${ms / MIN}`);
  };

  if (withPhone) phone = phoneOf(devices[0]!);
  /** The first device, as the web code and the native part of one Android app. */
  function phoneOf(s: Sim) {
    type Given = Pick<NativeReturn, 'bookId' | 'known' | 'kept'> & { from: KeptPlace | null };
    type Stored = Given & { handoff: Pick<Handoff, 'device' | 'book' | 'record' | 'base' | 'unsent' | 'question'>; full: boolean };
    /** On the phone's disk: it outlives every kill. */
    let disk: Stored | null = null;
    let owner: 'screens' | 'native' = 'screens';
    let alive = true;
    const { store, hang, held, release } = uploads[0]!;
    /** How long the native part takes to say who owns the book. */
    let answersIn = 0;

    /** The process ends. What was on its way in it changes nothing on the phone any more. */
    const kill = () => {
      end(s);
      alive = false;
      if (lastOn === s.id) stands = false;
    };
    const guard = () => {
      s.d.sync.setUploadGate(async () => {
        if (answersIn) await new Promise((resolve) => setTimeout(resolve, answersIn));
        return owner === 'screens';
      });
      alive = true;
    };
    const launch = () => {
      const { known } = s;
      Object.assign(s, start(s.id, s.kv, store), { known });
      guard();
    };

    const handOver = async () => {
      const { sync, state } = s.d;
      const handed = await sync.handOver(BOOK);
      const { parts } = entry(s.known, r.chance(0.3));
      const question = state().awaitingDecision || !!handed.record?.pendingConflict?.length;
      const book = { id: BOOK, title: BOOK, author: '', read: true, whole: true, narration: null, parts, chapters: [] };
      disk = structuredClone({ bookId: BOOK, handoff: { device: { id: s.id, name: s.id }, book, ...handed, question }, known: null, kept: null, from: null, full: false });
    };

    const leave = async () => {
      const word = r.chance(0.7);
      if (word) {
        const settled = s.d.sync.settled(12_000);
        await vi.advanceTimersByTimeAsync(held() ? 12_000 : 0);
        later();
        await settled;
        await handOver();
      }
      // What it goes on with then is from before: a mark taken away since comes back.
      else if (!flag) flag = null;
      owner = 'native';
      log.push(`${s.id} leaves the screen${word ? '' : ' without a word'}${held() ? ', an upload hangs' : ''}`);
    };

    const nativeListen = () => {
      if (!disk) return;
      const files = disk.handoff.book.parts.map((p) => p.fileId);
      // Play after a long pause looks in Drive first.
      const file = drive.files.get(PROGRESS);
      const here = () => disk!.kept ?? disk!.known?.record ?? disk!.handoff.record;
      const mine = here();
      if (file && !s.d.net.offline && !disk.handoff.question && !disk.full && r.chance(0.5)) {
        const record = JSON.parse(file.text) as ProgressRecord;
        const there = newest(entriesOf(record));
        const time = mine ? Date.parse(mine.listenedAt!) : -Infinity;
        if (there.at > time && !(mine && same({ ...mine, at: time }, there))) {
          if (!files.includes(there.partFileId)) disk.full = true;
          else {
            const { record: _before, ...rest } = { record: null, ...disk };
            const from = mine && { ...mine, listenedAt: listenedAtOf(mine as ProgressRecord), base: version() };
            disk = { ...rest, known: { record, version: file.version, heard: false }, kept: null, from };
            log.push(`native moves to ${there.partFileId}@${there.partOffsetMs / MIN}`);
            const { part, ms } = further(files, { part: files.indexOf(there.partFileId), ms: there.partOffsetMs });
            return nativeSave(files, part, ms);
          }
        }
      }
      const from = here();
      const index = from ? files.indexOf(from.partFileId) : 0;
      if (index < 0) return;
      const { part, ms } = further(files, { part: index, ms: from?.partOffsetMs ?? 0 });
      const end = files.length - 1;
      if (r.chance(0.1)) nativeSave(files, end, lengths.get(files[end]!)!, true);
      else nativeSave(files, part, ms);
    };
    const version = () => (disk!.known ? disk!.known.version : disk!.handoff.base);
    const nativeSave = (files: string[], part: number, ms: number, end = false) => {
      const { known, kept, handoff } = disk!;
      const before = handoff.book.parts.slice(0, part).reduce((sum, p) => sum + p.durationMs, 0);
      const place = { partFileId: files[part]!, partOffsetMs: ms, bookPositionMs: before + ms };
      const finished = end || !!(kept ?? known?.record ?? handoff.record)?.finished;
      disk!.kept = { ...place, speed: 1, finished, listenedAt: new Date().toISOString(), base: version() };
      if (end) flag = true;
      stopped(s.id, files[part]!, ms);
      stands = false;
      log.push(`native heard ${files[part]}@${ms / MIN}${finished ? ', finished' : ''}`);
    };

    const nativeSend = async () => {
      if (!disk || disk.full) return;
      const file = s.d.net.offline ? 'unreachable' : (drive.files.get(PROGRESS) ?? null);
      const result = attempt(disk.handoff, disk.known, disk.kept, file, new Date().toISOString());
      log.push(`native: ${result.action}`);
      if (result.action === 'keep') disk.full = true;
      if (result.action !== 'write') return;
      const { version } = await drive.put(PROGRESS, JSON.stringify(result.record));
      // Killed before it could note that: it still has the place, on the old version.
      if (r.chance(0.2)) return void log.push('native killed after sending');
      Object.assign(disk, { known: { record: result.record, version, heard: !!disk.kept || !!disk.known?.heard }, kept: null });
    };

    const comeBack = async () => {
      const given = disk && structuredClone({ bookId: BOOK, known: disk.known, kept: disk.kept });
      const moved = disk?.from ?? null;
      for (let killed = r.int(3); ; killed--) {
        if (!alive || r.chance(0.3)) {
          kill();
          launch();
        }
        s.d.net.offline = r.chance(0.2);
        if (r.chance(0.1)) void s.d.sync.flush(); // under way as the return comes
        /** The screens look already, or open the book, and the answer who owns it can be slow. */
        let looking: Promise<unknown> | null = null;
        /** In the library, at the same moment. */
        const marks = r.chance(0.1) ? r.chance(0.5) : null;
        if (marks !== null) {
          // The mark can go on another device's later place, as this phone's: the earlier one is then not offered.
          if (last !== ours) ours = null;
          void s.d.sync.setFinished(BOOK, marks);
          flag = null;
          for (let i = r.int(15); i > 0; i--) await Promise.resolve();
        } else if (r.chance(0.6)) {
          if (r.chance(0.3)) answersIn = r.of([10, 4_000, 20_000]);
          if (r.chance(0.3)) void s.d.sync.flush();
          looking = s.d.controller.currentBookId && r.chance(0.8) ? s.d.controller.recheck() : s.d.open(entry(s.known, false));
          if (answersIn) await vi.advanceTimersByTimeAsync(r.int(answersIn));
          for (let i = r.int(80); i > 0; i--) await Promise.resolve();
        }
        // A look that ran first moved on to later listening elsewhere, under this phone's name. It wins; Undo
        // can't offer the place that comes only now: nobody may look before the return.
        const local = s.d.local();
        const elsewhere = local && theirs.some((e) => same(e, { ...local, at: 0 }) && e.at === Date.parse(listenedAtOf(local)));
        const movedOn = looking && ours && elsewhere && Date.parse(listenedAtOf(local)) > ours.at;
        if (given) await s.d.sync.takeBack(given);
        if (looking) {
          owner = 'screens'; // it hears that all was taken
          await vi.advanceTimersByTimeAsync(answersIn && 90_000);
          later();
          answersIn = 0;
          await settle();
        }
        if (movedOn && ours && !holds().some((e) => same(e, ours!))) ours = null;
        log.push(`${s.id} takes back${s.d.net.offline ? ' offline' : ''}${looking ? ' during a look' : ''}`);
        await settle();
        check('taken back');
        if (s.d.asked() && r.chance(0.5)) {
          owner = 'screens';
          await listen(s);
        }
        if (killed <= 0) break;
        // The screens go on, and are killed before the native part hears that it may forget.
        owner = 'screens';
        if (r.chance(0.5)) await flush(s);
        if (r.chance(0.5)) {
          void s.d.open(entry(s.known, false));
          await settle();
          if (r.chance(0.6)) await listen(s);
        }
        kill();
        owner = 'native';
      }
      owner = 'screens';
      if (disk) Object.assign(disk, { known: null, kept: null, from: null, full: true });
      // The bar offers where the native part was before it moved.
      if (moved && ours && same({ ...moved, at: 0 }, ours)) ours = null;
      // The book can still be open, with a question or a bar from before.
      if (!s.d.controller.currentBookId || r.chance(0.6)) void s.d.open(entry(s.known, r.chance(0.2)));
      else {
        void s.d.controller.recheck();
        await settle();
        if (r.chance(0.5)) await listen(s);
      }
      await settle();
      await flush(s);
      if (r.chance(0.9)) await handOver();
    };

    /** Where a place of the phone can be. */
    const holds = (): Entry[] => {
      const kv = (key: string) => s.kv.map.get(key);
      const queued = kv(`syncq/${PROGRESS}`) as { text: string } | undefined;
      const local = kv(PROGRESS.replace('.json', '')) as ProgressRecord | undefined;
      const known = disk && entriesOf((disk.known ?? disk.handoff).record ?? ({ partFileId: '' } as ProgressRecord));
      return [
        ...(local ? entriesOf(local) : []),
        ...recordsIn(queued?.text),
        ...recordsIn(drive.files.get(PROGRESS)?.text),
        ...(owner === 'native' ? [...(known ?? []), ...[disk?.kept, disk?.from].flatMap((p) => (p ? [{ ...p, at: 0 }] : []))] : []),
      ];
    };
    /** The last place listened to on the phone is not gone. */
    const check = (when: string) => {
      // Later listening was adopted, but its audio did not load: the question offers the place, as Undo would.
      const q = s.d.asked();
      const offered = q?.kind === 'conflict' ? q.entries : q?.local ? [q.local] : [];
      if (follow && ours && offered.some((e) => same({ ...e, at: 0 }, ours!)) && !holds().some((e) => same(e, ours!))) ours = null;
      if (ours && !holds().some((e) => same(e, ours!))) {
        throw new Error(`${when}: ${ours.partFileId}@${ours.partOffsetMs / MIN}, listened to on the phone, is nowhere`);
      }
    };

    launch();
    return {
      check,
      /** One step of the phone's own; false when it does what every device does. */
      async step(): Promise<boolean> {
        const what = r.int(10);
        if (owner === 'screens') {
          if (what === 1 && !held()) {
            hang();
            return false;
          }
          if (what < 7) return false;
          await leave();
        } else if (what < 4) nativeListen();
        else if (what < 7) await nativeSend();
        else if (what === 7) {
          s.d.net.offline = !s.d.net.offline;
        } else if (what === 8) {
          if (alive && r.chance(0.5)) {
            await flush(s);
            log.push('the screens wake up');
          } else kill();
        } else await comeBack();
        return true;
      },
      kill,
      guard,
      sending: () => owner === 'native' && wrong.push('the screens sent a place while the native part owned it'),
      handOver,
      async end() {
        if (owner !== 'native') return;
        await comeBack();
        await release(r.chance(0.7));
      },
    };
  }

  try {
    for (const s of devices) await relaunch(s, false, true);
    for (let i = 0; i < STEPS; i++) {
      now += r.of([0, 1, 5, 60, 600]);
      at(now);
      const s = alone ? devices[0]! : r.of(devices);
      const own = s === devices[0] ? phone : null;
      if (uploadsBy(s).held() && r.chance(0.2)) {
        await uploadsBy(s).release(r.chance(0.7));
        standing();
        expect(wrong.join('; ')).toBe('');
        phone?.check(`step ${i}`);
        continue;
      }
      if (own && (await own.step())) {
        await settle();
        expect(wrong.join('; ')).toBe('');
        own.check(`step ${i}`);
        continue;
      }
      const what = r.int(10);
      if (what < 4) await listen(s);
      else if (what < 6) {
        const offline = r.chance(0.3);
        log.push(`${s.id} starts${offline ? ' offline' : ''}`);
        await relaunch(s, offline, r.chance(0.6));
      } else if (what === 6) {
        s.d.net.offline = !s.d.net.offline;
        if (!s.d.net.offline) await flush(s);
        log.push(`${s.id} ${s.d.net.offline ? 'offline' : 'online'}`);
      } else if (what === 7) {
        log.push(`${s.id} comes back`);
        await look(s, 1);
        await settle();
        s.d.player.failLoad = false;
      } else if (what === 8 && r.chance(0.5)) {
        if (s.d.state().awaitingDecision || !s.d.player.sources.length) continue;
        const finished = r.chance(0.6);
        now += 1;
        at(now);
        if (r.chance(0.7)) await s.d.controller.markFinished(finished);
        else {
          await s.d.sync.setFinished(BOOK, finished); // in the library
          await relaunch(s, s.d.net.offline, false);
        }
        flag = finished;
        log.push(`${s.id} ${finished ? 'finished' : 'not finished'}`);
      } else if (alone && what === 9 && r.chance(0.5)) {
        if (s.d.net.offline) continue;
        await s.d.sync.forget(BOOK);
        await s.d.open(entry(s.known, false));
        [last, ours, flag] = [null, null, false];
        log.push(`${s.id} forgets the book`);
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
      standing();
      expect(wrong.join('; ')).toBe('');
      phone?.check(`step ${i}`);
      if (own && r.chance(0.9)) await own.handOver();
    }

    for (const up of uploads) await up.release(r.chance(0.7));
    standing();
    expect(wrong.join('; ')).toBe('');
    await phone?.end();
    for (const s of devices) {
      s.d.net.offline = false;
      await flush(s);
      phone?.check(`${s.id} sends all`);
    }
    for (const s of devices) {
      now += 1;
      at(now);
      await relaunch(s, false, true);
      expect(wrong.join('; ')).toBe('');
      phone?.check(`${s.id} opens`);
      const place = last as Entry | null;
      if (alone && !place && !orphan) expect(newest([...recordsIn(drive.files.get(PROGRESS)?.text), { partFileId: '', partOffsetMs: 0, at: 0 }]).partOffsetMs, 'a forgotten place').toBe(0);
      const q = s.d.asked();
      if (!q && drive.files.has(PROGRESS)) {
        const saved = [drive.record(), s.d.local()].map((x) => x.finished);
        if (alone && flag !== null) expect(saved, `${s.id}: finished`).toEqual([flag, flag]);
        else if (flagsAgree) expect(saved[1], `${s.id}: finished as in Drive`).toBe(saved[0]);
      }
      if (!place || !folder.includes(place.partFileId)) continue;
      // Under a question nobody answered yet, listening stays on its own device.
      if (s.id !== lastOn && devices.find((x) => x.id === lastOn)!.d.local()?.pendingConflict) continue;
      if (q) {
        const places = q.kind === 'conflict' ? q.entries : [q.remote, ...(q.local ? [q.local] : [])];
        const asked = places.some((e) => same({ ...e, at: 0 }, place));
        expect(asked, `${s.id}: is not asked about ${place.partFileId}@${place.partOffsetMs / MIN}`).toBe(true);
        continue;
      }
      const { player } = s.d;
      expect(player.sources[player.part]!.fileId, `${s.id}: file`).toBe(place.partFileId);
      expect(Math.abs(player.ms - place.partOffsetMs), `${s.id}: time in the file`).toBeLessThanOrEqual(30_000);
    }
  } catch (err) {
    const show = (x: ProgressRecord | undefined) =>
      x && `${[x, ...(x.pendingConflict ?? [])].map((e) => `${e.deviceId}:${e.partFileId}@${e.partOffsetMs / MIN} ${e.listenedAt?.slice(8, 16)}`).join(' + ')}${x.finished ? ' finished' : ''}`;
    const text = (x: unknown) => x && show(JSON.parse((x as { text: string }).text) as ProgressRecord);
    const shows = ({ d }: Sim) => {
      const q = d.asked();
      const places = q?.kind === 'conflict' ? q.entries : q ? [q.remote, ...(q.local ? [q.local] : [])] : [];
      return `plays ${d.player.where()}${q ? `, asks ${places.map((e) => `${e.partFileId}@${e.partOffsetMs / MIN}`).join(' or ')}` : ''}`;
    };
    const state = devices.map((s) => `${s.id}: ${show(s.d.local())}, queued ${text(s.kv.map.get(`syncq/${PROGRESS}`))}, ${shows(s)}`);
    log.push(`Drive: ${text(drive.files.get(PROGRESS))}`, ...state);
    throw new Error(`seed ${seed}${follow ? '' : ', asking'}${alone ? ', the phone alone' : ''}: ${(err as Error).message}\n${log.join('\n')}`);
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {}); // offline as a forgotten file is to go
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it(`every device ends where the newest listening was (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed);
});

it(`also when one is a phone whose native part takes over off screen (${RUNS} lives)`, { timeout: 600_000 }, async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++) await live(seed, true);
});
