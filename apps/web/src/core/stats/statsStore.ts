/**
 * The statistics on this device and in Drive (plan 8). Each device has one file a month, `stats/<device>/<month>.json`,
 * and only that device writes it, so nothing is ever written over; what the user says about them is in
 * `stats-marks.json`, which all write. Another tab may use the same storage, so every write starts from what is stored.
 *
 * Local keys, outside what Clear cache removes: `bard-stats/own/<month>`, `bard-stats/other/<file>`, `bard-stats/marks`.
 */
import type { KeyValueStore } from '../../platform/types';
import { inTime } from '../drive/timeLimit';
import type { AppDataStore } from '../sync/syncEngine';
import { isGone, joinMarks, NO_MARKS, parseMarks, type BookMarks, type Marks } from './marks';
import { joinLogs, logText, monthOf, NO_LOG, parseLog, withStretch, type BookFacts, type MonthLog, type Stretch } from './stretch';

const FOLDER = 'stats/';
const MARKS_FILE = 'stats-marks.json';
const OWN = 'bard-stats/own/';
const OTHER = 'bard-stats/other/';
const MARKS = 'bard-stats/marks';
const READ_LIMIT_MS = 15_000;

interface OwnMonth {
  text: string;
  /** Not in Drive yet as it is here. */
  isNew: boolean;
  /** Drive's version that this one holds; null when none was seen. */
  version: string | null;
}
interface OtherMonth {
  text: string;
  version: string;
}
interface OwnMarks {
  marks: Marks;
  isNew: boolean;
  version: string | null;
}

/** One device's lists together. */
export interface DeviceLog extends MonthLog {
  device: string;
}

const without = (log: MonthLog, marks: Marks): MonthLog => {
  const rows = log.rows.filter((r) => !isGone(marks, r));
  return rows.length === log.rows.length ? log : { books: log.books, rows };
};

export class StatsStore {
  private readonly listeners = new Set<() => void>();
  private writing: Promise<unknown> = Promise.resolve();
  private running: Promise<void> | null = null;
  private queued: Promise<void> | null = null;

  constructor(private readonly deps: { remote: AppDataStore; local: KeyValueStore; deviceId: string; now?: () => Date }) {}

  /** Called when anything here has changed. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private tell(): void {
    for (const fn of [...this.listeners]) fn();
  }

  /** One at a time, and none waits for Drive. */
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const run = this.writing.then(work);
    this.writing = run.catch(() => {});
    return run;
  }

  private nowMs(): number {
    return (this.deps.now?.() ?? new Date()).getTime();
  }

  /** Resolves once they are stored here. Rejects when they can't be, or a newer Bard's list is there. */
  async add(stretches: Stretch[], facts: Record<string, BookFacts>): Promise<void> {
    if (stretches.length === 0) return;
    await this.inTurn(async () => {
      const months = new Map<string, Stretch[]>();
      for (const s of stretches) months.set(monthOf(s.at), [...(months.get(monthOf(s.at)) ?? []), s]);
      for (const [month, more] of months) {
        await this.changeOwn(month, (log) => ({
          books: { ...log.books, ...Object.fromEntries(more.flatMap((s) => (facts[s.book] ? [[s.book, facts[s.book]!]] : []))) },
          rows: more.reduce((rows, s) => withStretch(rows, s, facts[s.book]?.kind ?? 'a'), log.rows),
        }));
      }
    });
    this.tell();
  }

  /** `change` gets what is stored, and gives the same back when there is nothing to do. */
  private async changeOwn(month: string, change: (log: MonthLog) => MonthLog, version?: string | null): Promise<void> {
    const key = OWN + month;
    const stored = await this.deps.local.get<OwnMonth>(key);
    const log = stored ? parseLog(stored.text) : NO_LOG;
    if (log === 'newer') throw new Error('A newer Bard stored the statistics.');
    const next = change(log ?? NO_LOG);
    const isChanged = next !== log;
    if (!isChanged && (version === undefined || !stored)) return;
    await this.deps.local.set<OwnMonth>(key, {
      text: isChanged ? logText(next) : stored!.text,
      isNew: isChanged || (stored?.isNew ?? false),
      version: version === undefined ? (stored?.version ?? null) : version,
    });
  }

  private async ownMarks(): Promise<OwnMarks> {
    const stored = await this.deps.local.get<OwnMarks>(MARKS);
    const marks = parseMarks(stored?.marks);
    if (marks === 'newer') throw new Error('A newer Bard stored what was said about the statistics.');
    return marks ? { marks, isNew: stored!.isNew, version: stored!.version } : { marks: NO_MARKS, isNew: false, version: null };
  }

  async marks(): Promise<Marks> {
    return this.inTurn(async () => (await this.ownMarks()).marks);
  }

  /** All devices, without what is deleted. */
  async all(): Promise<{ logs: DeviceLog[]; marks: Marks }> {
    return this.inTurn(async () => {
      const { local, deviceId } = this.deps;
      const { marks } = await this.ownMarks();
      const devices = new Map<string, MonthLog>();
      const take = (device: string, text: string | undefined): void => {
        const log = text === undefined ? null : parseLog(text);
        if (log && log !== 'newer') devices.set(device, joinLogs(devices.get(device) ?? NO_LOG, without(log, marks)));
      };
      for (const key of (await local.keys(OWN)).sort()) take(deviceId, (await local.get<OwnMonth>(key))?.text);
      for (const key of (await local.keys(OTHER)).sort()) take(key.slice(OTHER.length + FOLDER.length).split('/')[0]!, (await local.get<OtherMonth>(key))?.text);
      return { logs: [...devices].map(([device, log]) => ({ device, ...log })), marks };
    });
  }

  /** The user's word about one book. */
  async mark(book: string, said: { deleted: true } | { round: number | null } | { guess: { listened: number; read: number } | null }): Promise<void> {
    const now = this.nowMs();
    await this.say((marks) => {
      const was = marks.books[book] ?? {};
      const next: BookMarks =
        'deleted' in said ? { goneBefore: now }
        : 'round' in said ? { ...was, round: { is: said.round, set: Math.max(now, (was.round?.set ?? 0) + 1) } }
        : { ...was, guess: { is: said.guess, set: Math.max(now, (was.guess?.set ?? 0) + 1) } };
      return { ...marks, books: { ...marks.books, [book]: next } };
    });
  }

  async deleteAll(): Promise<void> {
    const now = this.nowMs();
    await this.say(() => ({ v: 1, goneBefore: now, books: {} }));
  }

  private async say(change: (marks: Marks) => Marks): Promise<void> {
    await this.inTurn(async () => {
      const own = await this.ownMarks();
      const marks = change(own.marks);
      await this.deps.local.set<OwnMarks>(MARKS, { ...own, marks, isNew: true });
      await this.dropGone(marks);
    });
    this.tell();
  }

  /** Deleted is deleted: from this device's own lists. The other devices see to theirs. */
  private async dropGone(marks: Marks): Promise<void> {
    for (const key of await this.deps.local.keys(OWN)) await this.changeOwn(key.slice(OWN.length), (log) => without(log, marks)).catch(() => {});
  }

  /** Exchanges with Drive. One at a time; a call during a run queues one more. Never rejects: the next one tries again. */
  sync(): Promise<void> {
    if (this.queued) return this.queued;
    if (!this.running) return this.begin();
    this.queued = this.running.then(() => {
      this.queued = null;
      return this.begin();
    });
    return this.queued;
  }

  private begin(): Promise<void> {
    this.running = this.run()
      .catch((e: unknown) => console.warn('bard statistics: could not exchange with Drive:', e))
      .finally(() => (this.running = null));
    return this.running;
  }

  private async run(): Promise<void> {
    const { remote, local, deviceId } = this.deps;
    const inDrive = new Map((await inTime(() => remote.list('stats'), READ_LIMIT_MS)).map((f) => [f.name, f.version]));
    await this.syncMarks(inDrive.get(MARKS_FILE) ?? null);

    const mine = `${FOLDER}${deviceId}/`;
    const monthIn = (name: string): string | null => (name.startsWith(mine) ? (/^(\d{4}-\d{2})\.json$/.exec(name.slice(mine.length))?.[1] ?? null) : null);
    const months = new Set([...(await local.keys(OWN)).map((k) => k.slice(OWN.length)), ...[...inDrive.keys()].flatMap((n) => monthIn(n) ?? [])]);
    for (const month of [...months].sort()) await this.syncOwn(month, inDrive.get(`${mine}${month}.json`) ?? null);

    let isNews = false;
    const others = [...inDrive].filter(([name]) => name.startsWith(FOLDER) && !name.startsWith(mine));
    for (const [name, version] of others) {
      const known = await local.get<OtherMonth>(OTHER + name);
      if (known?.version === version) continue;
      const file = await inTime(() => remote.get(name), READ_LIMIT_MS);
      if (!file) continue;
      await local.set<OtherMonth>(OTHER + name, { text: file.text, version });
      isNews = true;
    }
    const names = new Set(others.map(([name]) => name));
    for (const key of await local.keys(OTHER)) {
      if (names.has(key.slice(OTHER.length))) continue;
      await local.del(key);
      isNews = true;
    }
    if (isNews) this.tell();
  }

  private async syncMarks(version: string | null): Promise<void> {
    const { remote, local } = this.deps;
    const before = await this.inTurn(() => this.ownMarks());
    if (!before.isNew && before.version === version) return;
    let theirs: Marks | null = null;
    if (version !== null && version !== before.version) {
      const file = await inTime(() => remote.get(MARKS_FILE), READ_LIMIT_MS);
      let raw: unknown = null;
      try {
        raw = JSON.parse(file?.text ?? 'null');
      } catch {
        // Unreadable: this device's takes its place.
      }
      const read = parseMarks(raw);
      if (read === 'newer') return;
      theirs = read;
    }
    const joined = await this.inTurn(async () => {
      const own = await this.ownMarks();
      const marks = theirs ? joinMarks(own.marks, theirs) : own.marks;
      const isNew = theirs ? JSON.stringify(marks) !== JSON.stringify(joinMarks(theirs, NO_MARKS)) : own.isNew;
      await local.set<OwnMarks>(MARKS, { marks, isNew, version });
      await this.dropGone(marks);
      return { marks, isNew };
    });
    if (theirs) this.tell();
    if (!joined.isNew) return;
    const text = JSON.stringify(joined.marks);
    const put = await remote.put(MARKS_FILE, text);
    await this.inTurn(async () => {
      const own = await this.ownMarks();
      await local.set<OwnMarks>(MARKS, { ...own, version: put.version, isNew: JSON.stringify(own.marks) !== text });
    });
  }

  private async syncOwn(month: string, version: string | null): Promise<void> {
    const { remote, local, deviceId } = this.deps;
    const name = `${FOLDER}${deviceId}/${month}.json`;
    const key = OWN + month;
    const before = await this.inTurn(() => local.get<OwnMonth>(key));
    // Drive has something that isn't here: from before this device lost its storage, or from another tab.
    if (version !== null && version !== before?.version) {
      const file = await inTime(() => remote.get(name), READ_LIMIT_MS);
      const theirs = file && parseLog(file.text);
      if (theirs === 'newer') return;
      await this.inTurn(async () => {
        const { marks } = await this.ownMarks();
        await this.changeOwn(month, (log) => {
          const joined = theirs ? without(joinLogs(log, theirs), marks) : log;
          return logText(joined) === logText(log) ? log : joined;
        }, version);
        const own = await local.get<OwnMonth>(key);
        if (own) await local.set<OwnMonth>(key, { ...own, isNew: !theirs || logText(theirs) !== own.text });
      });
      if (theirs) this.tell();
    }
    const own = await this.inTurn(() => local.get<OwnMonth>(key));
    if (!own?.isNew) return;
    const log = parseLog(own.text);
    if (log === 'newer' || log === null) return;
    // An emptied month goes: nobody wants to keep a list of what they deleted.
    const put = log.rows.length > 0 ? await remote.put(name, own.text) : null;
    if (!put && version !== null) await remote.del(name);
    await this.inTurn(async () => {
      const now = await local.get<OwnMonth>(key);
      if (!now) return;
      const isSame = now.text === own.text;
      if (isSame && !put) await local.del(key);
      else await local.set<OwnMonth>(key, { ...now, isNew: !isSame, version: put?.version ?? null });
    });
  }

  /** Whoever signs in here next must not get it. What isn't in Drive yet stays, as with the places. */
  async signedOut(): Promise<void> {
    await this.inTurn(async () => {
      const { local } = this.deps;
      for (const key of await local.keys(OTHER)) await local.del(key);
      for (const key of await local.keys(OWN)) if (!(await local.get<OwnMonth>(key))?.isNew) await local.del(key);
      if (!(await this.ownMarks().catch(() => ({ isNew: true }))).isNew) await local.del(MARKS);
    });
    this.tell();
  }
}
