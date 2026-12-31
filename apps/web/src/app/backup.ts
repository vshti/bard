/** Saves everything of the listener's in one file, and takes such a file back. `core/backup.ts` says what stays of what. */
import { inTime } from '../core/drive/timeLimit';
import { isKept, joinedSettings, mustRead, readBackup, restorePlan, SETTINGS_FILE, toldOf, writeBackup, type Backup, type Now } from '../core/backup';
import type { ProgressRecord } from '../core/sync/records';
import type { Settings } from '../core/sync/settingsStore';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';
import { runPool } from './pool';

export type Progress = (done: number, all: number) => void;

export type BackupProblem = 'offline' | 'not-one' | 'newer';
export class BackupError extends Error {
  constructor(readonly why: BackupProblem) {
    super(`backup: ${why}`);
    this.name = 'BackupError';
  }
}

export interface FoundBackup {
  madeAt: string;
  device: string;
  /** What Bard lacks of it, a line each. None: it has it all. */
  news: string[];
  /** Rejects when some could not be written; what was stays, and once more does the rest. */
  restore(onProgress?: Progress): Promise<void>;
}

export interface Backups {
  /** Rejects with a `BackupError` when not all of it could be read: a backup with holes is none. */
  make(onProgress?: Progress): Promise<{ name: string; file: Blob }>;
  /** False: the listener chose no place for it. */
  save(made: { name: string; file: Blob }): Promise<boolean>;
  /** When one was last saved on this device; null: never. */
  last(): Promise<string | null>;
  /** Changes nothing yet. Rejects with a `BackupError`. */
  look(file: Blob, onProgress?: Progress): Promise<FoundBackup>;
}

export interface BackupDeps {
  remote: AppDataStore;
  local: KeyValueStore;
  deviceName(): string;
  now(): Date;
  hasDrive(): boolean;
  settings(): Settings;
  /** Applies and stores them; also reads folders that are new. */
  changeSettings(next: Settings): Promise<void>;
  /** Brings Drive up to date with this device. Never rejects. */
  send(): Promise<void>;
  /** Shows what Drive has now. Never rejects. */
  show(): Promise<void>;
  /** Hands the file over. */
  saveFile(name: string, file: Blob): Promise<boolean>;
}

const LAST = 'bard-last-backup';
/** So many files are read or written at a time. */
const AT_ONCE = 6;
/** What is not in Drive by then is left out of the backup, or comes to it after the restore. */
const SEND_MS = 30_000;

/** The day where the listener is. */
const dayOf = (d: Date): string => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('-');

export function createBackups(deps: BackupDeps): Backups {
  const { remote, local } = deps;
  const sendSoon = (): Promise<void> => inTime(() => deps.send(), SEND_MS).catch(() => {});

  /** All of these files that are there. */
  async function readAll(names: string[], onProgress: Progress = () => {}): Promise<Record<string, string>> {
    const texts: Record<string, string> = {};
    let done = 0;
    onProgress(0, names.length);
    await runPool(names, AT_ONCE, async (name) => {
      const file = await remote.get(name);
      if (file) texts[name] = file.text;
      onProgress(++done, names.length);
    });
    return texts;
  }

  async function online<T>(work: () => Promise<T>): Promise<T> {
    if (!deps.hasDrive()) throw new BackupError('offline');
    return work().catch((e: unknown) => {
      console.warn('bard backup: Drive did not answer:', e);
      throw e instanceof BackupError ? e : new BackupError('offline');
    });
  }

  async function planFor(backup: Backup, onProgress?: Progress): Promise<{ files: Map<string, string>; settings: Settings | null }> {
    const names = new Set((await remote.list('')).map((f) => f.name));
    const kept = Object.keys(backup.files);
    const places: Now['places'] = {};
    for (const name of kept) {
      const id = /^progress\/(.+)\.json$/.exec(name)?.[1];
      const here = id && !names.has(name) ? await local.get<ProgressRecord>(`progress/${id}`) : undefined;
      if (id && here) places[id] = here;
    }
    const texts = await readAll(kept.filter((name) => names.has(name) && mustRead(name)), onProgress);
    const settings = backup.files[SETTINGS_FILE];
    return { files: restorePlan(backup, { names, texts, places }), settings: settings === undefined ? null : joinedSettings(settings, deps.settings()) };
  }

  async function restore(backup: Backup, onProgress: Progress = () => {}): Promise<void> {
    await sendSoon();
    // Anew, as time has gone by since it was looked at.
    const { files, settings } = await planFor(backup);
    const all = [...files];
    let done = 0;
    onProgress(0, all.length);
    let failure: unknown = null;
    const put = async ([name, text]: [string, string]): Promise<void> => {
      if (failure) return;
      try {
        await remote.put(name, text);
        onProgress(++done, all.length);
      } catch (e) {
        failure ??= e;
      }
    };
    const isPicture = ([name]: [string, string]): boolean => name.startsWith('edit-covers/');
    await runPool(all.filter(isPicture), AT_ONCE, put);
    await runPool(all.filter((f) => !isPicture(f)), AT_ONCE, put);
    if (settings && !failure) await deps.changeSettings(settings);
    await deps.show();
    if (failure) throw failure;
  }

  return {
    make: (onProgress) =>
      online(async () => {
        await sendSoon();
        const names = (await remote.list('')).map((f) => f.name).filter(isKept);
        const files = await readAll(names, onProgress);
        const now = deps.now();
        const text = writeBackup({ madeAt: now.toISOString(), device: deps.deviceName(), files });
        return { name: `Bard backup ${dayOf(now)}.json`, file: new Blob([text], { type: 'application/json' }) };
      }),

    async save({ name, file }) {
      const isSaved = await deps.saveFile(name, file);
      if (isSaved) await local.set(LAST, deps.now().toISOString()).catch(() => {});
      return isSaved;
    },

    last: async () => (await local.get<string>(LAST).catch(() => undefined)) ?? null,

    async look(file, onProgress) {
      const backup = readBackup(await file.text().catch(() => ''));
      if (!backup) throw new BackupError('not-one');
      if (backup === 'newer') throw new BackupError('newer');
      const { files, settings } = await online(async () => {
        await sendSoon();
        return planFor(backup, onProgress);
      });
      return {
        madeAt: backup.madeAt,
        device: backup.device,
        news: toldOf([...files.keys(), ...(settings ? [SETTINGS_FILE] : [])]),
        restore: (onProgress) => online(() => restore(backup, onProgress)),
      };
    },
  };
}
