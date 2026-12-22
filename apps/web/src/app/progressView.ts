/** Display-only progress view (A8; plan 1.2 Task 0, split out of `ui/stores/app.ts`). */
import type { ProgressRecord } from '../core/sync/records';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';
import { runPool } from './pool';

/** A book's last known title, kept so a book that left the library still has a name (M6). */
export interface KnownTitle {
  title: string;
  author?: string;
}

interface ViewEntry {
  version: string;
  record: ProgressRecord;
  lastTitle?: string;
  lastAuthor?: string;
}

const VIEW_PREFIX = 'progressview/';

function newer(a: ProgressRecord | undefined, b: ProgressRecord): ProgressRecord {
  if (!a) return b;
  return Date.parse(b.updatedAt) > Date.parse(a.updatedAt) ? b : a;
}

/**
 * Loads `progress/<bookId>.json` records from appDataFolder into a map keyed
 * by book id, for display only (rings, Continue, filters).
 *
 * Finding #9: this must never write the sync engine's keys
 * (`progress/<id>`, `syncbase/*`) — doing so made other devices' moves look
 * "already seen", so `SyncEngine.open` skipped the prompt and an offline
 * queue lost its base. It keeps its own view cache (`progressview/<file>`,
 * holding `{version, record, lastTitle}`) to skip unchanged files. Corrupt or
 * foreign files are skipped without breaking the rest of the load.
 *
 * Plan 1.2 Task 5:
 * - I3: when Drive can't be listed, the view comes from the view cache,
 *   overlaid with this device's local records (the newer `updatedAt` wins).
 * - M6: `current` (the books in the library now) refreshes each cached
 *   entry's `lastTitle`/`lastAuthor`; `titles` returns every one known.
 */
export async function loadProgressView(
  remote: AppDataStore,
  local: KeyValueStore,
  current: Record<string, KnownTitle> = {},
): Promise<ProgressView> {
  let files: Array<{ name: string; version: string }>;
  try {
    files = await remote.list('progress/');
  } catch {
    return loadCachedProgressView(local, current);
  }
  const records: Record<string, ProgressRecord> = {};
  const titles: Record<string, KnownTitle> = {};
  const note = noter(local, current, titles);
  // Plan 1.2 Task 8: six files at a time, not one after another.
  await runPool(files, 6, async (file) => {
    if (!file.name.endsWith('.json')) return;
    const bookId = file.name.slice('progress/'.length, -'.json'.length);
    if (!bookId) return;
    const viewKey = `${VIEW_PREFIX}${file.name}`;
    const cached = await local.get<ViewEntry>(viewKey);
    if (cached && cached.version === file.version) {
      records[bookId] = cached.record;
      await note(viewKey, cached, bookId);
      return;
    }
    try {
      const fetched = await remote.get(file.name);
      if (!fetched) return;
      const parsed = JSON.parse(fetched.text) as ProgressRecord;
      if (!parsed || parsed.schemaVersion !== 1 || parsed.bookId !== bookId) return;
      records[bookId] = parsed;
      const entry: ViewEntry = {
        version: fetched.version,
        record: parsed,
        ...(cached?.lastTitle ? { lastTitle: cached.lastTitle, lastAuthor: cached.lastAuthor } : {}),
      };
      await local.set(viewKey, entry);
      await note(viewKey, entry, bookId);
    } catch {
      // Corrupt file — skip it, keep loading the rest.
    }
  });
  return { records, titles };
}

/**
 * The view from local state only: the view cache overlaid with this device's
 * `progress/*` records (newer `updatedAt` wins). Used offline (I3) and for
 * the first paint at startup (plan 1.2 Task 8).
 */
export async function loadCachedProgressView(
  local: KeyValueStore,
  current: Record<string, KnownTitle> = {},
): Promise<ProgressView> {
  const records: Record<string, ProgressRecord> = {};
  const titles: Record<string, KnownTitle> = {};
  const note = noter(local, current, titles);
  for (const viewKey of await local.keys(VIEW_PREFIX)) {
    if (!viewKey.startsWith(VIEW_PREFIX)) continue;
    const entry = await local.get<ViewEntry>(viewKey);
    if (!entry?.record?.bookId) continue;
    records[entry.record.bookId] = entry.record;
    await note(viewKey, entry, entry.record.bookId);
  }
  for (const key of await local.keys('progress/')) {
    if (!key.startsWith('progress/')) continue;
    const rec = await local.get<ProgressRecord>(key);
    if (rec?.bookId) records[rec.bookId] = newer(records[rec.bookId], rec);
  }
  return { records, titles };
}

export interface ProgressView {
  records: Record<string, ProgressRecord>;
  titles: Record<string, KnownTitle>;
}

/** Records a book's current title in its view entry; collects the known titles. */
function noter(local: KeyValueStore, current: Record<string, KnownTitle>, titles: Record<string, KnownTitle>) {
  return async (viewKey: string, entry: ViewEntry, bookId: string): Promise<void> => {
    const now = current[bookId];
    if (now && (now.title !== entry.lastTitle || now.author !== entry.lastAuthor)) {
      entry = { ...entry, lastTitle: now.title, lastAuthor: now.author };
      await local.set(viewKey, entry);
    }
    if (entry.lastTitle) titles[bookId] = { title: entry.lastTitle, author: entry.lastAuthor };
  };
}


/** The records only (kept for callers and tests from before Task 5). */
export async function loadProgressRecords(
  remote: AppDataStore,
  local: KeyValueStore,
): Promise<Record<string, ProgressRecord>> {
  return (await loadProgressView(remote, local)).records;
}
