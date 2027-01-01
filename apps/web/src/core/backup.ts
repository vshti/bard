/**
 * A backup: everything of the listener's that Bard keeps in its hidden folder in Drive, as one file. Taking it back only
 * adds: of each thing the later one stays, so a place never goes back, and what was deleted since stays deleted.
 * Pure functions.
 */
import { CARD_PREFIX } from './link/card';
import { mergeExplained, parseExplained } from './explain/records';
import { mergeLinks, parseLink, type Link } from './hardcover/records';
import { COVER_APPDATA_PREFIX } from './library/covers';
import { editedCover, mergeEdits, parseEdits } from './library/edits';
import { SETTLED_FILE } from './sync/settledStore';
import { mergeHidden, NONE_HIDDEN, parseHidden } from './library/hidden';
import { INDEX_FILE } from './library/index';
import { rootIdsOf, withRoots } from './library/roots';
import { isGone, joinMarks, NO_MARKS, parseMarks, type Marks } from './stats/marks';
import { joinLogs, logText, NO_LOG, parseLog } from './stats/stretch';
import { listenedAtOf, mergeBookmarks, timeOf, type Bookmark, type ProgressRecord } from './sync/records';
import { ASKS_FOLDER, SPOKEN_FOLDER } from './spoken/record';
import { DEFAULT_SETTINGS, type Settings } from './sync/settingsStore';
import type { Overrides } from './types';

export interface Backup {
  /** ISO. */
  madeAt: string;
  device: string;
  /** By their names in Drive, as they are there. */
  files: Record<string, string>;
}

export const SETTINGS_FILE = 'settings.json';
export const MARKS_FILE = 'stats-marks.json';
/** The list of what to play next: `{ books: { <id>: { at, … } } }`. */
const UP_NEXT_FILE = 'upNext.json';
/** When books were read before: `{ books: { <id>: { at, … } } }`. */
const READINGS_FILE = 'readings.json';
/** What a book sounds like: `{ books: { <id>: { <choice>: { at, to } } } }`. */
const SOUND_FILE = 'sound.json';
/** The openings and credits that are left out: `{ books: { <id>: { <which>: { at, to } } } }`. */
const EDGES_FILE = 'edges.json';
/** Which audiobook is the voice of which ebook: `{ books: { <ebook id>: { at, to, … } } }`. */
const PAIRS_FILE = 'pairs.json';
/** The chapters that were found, or taken away: `{ books: { <id>: { at, … } } }`. */
const FOUND_FILE = 'found-chapters.json';
const EDIT_COVERS = 'edit-covers/';

/**
 * Not what Bard makes anew from the books, nor the notes that a font was removed, nor how devices found each other. The
 * text of audiobooks would make it many times as large, and nobody waits any more for one that was asked for then.
 */
export const isKept = (name: string): boolean =>
  name !== INDEX_FILE && ![COVER_APPDATA_PREFIX, SPOKEN_FOLDER, ASKS_FOLDER, CARD_PREFIX].some((p) => name.startsWith(p)) && !name.endsWith('.gone');

export const writeBackup = ({ madeAt, device, files }: Backup): string => JSON.stringify({ app: 'bard', kind: 'backup', v: 1, madeAt, device, files });

const isDict = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
function read(text: string | null | undefined): unknown {
  try {
    return JSON.parse(text ?? 'null');
  } catch {
    return null;
  }
}

/** Null: not a backup of Bard's. */
export function readBackup(text: string): Backup | 'newer' | null {
  const raw = read(text);
  if (!isDict(raw) || raw.app !== 'bard' || raw.kind !== 'backup' || typeof raw.v !== 'number') return null;
  if (raw.v > 1) return 'newer';
  if (!isDict(raw.files) || typeof raw.madeAt !== 'string' || Number.isNaN(Date.parse(raw.madeAt))) return null;
  const files = Object.entries(raw.files).filter((e): e is [string, string] => typeof e[1] === 'string' && isKept(e[0]));
  return { madeAt: raw.madeAt, device: typeof raw.device === 'string' ? raw.device : '', files: Object.fromEntries(files) };
}

// ---- one file: what Drive should have; null when that is what it has, or the backup's can't be used

const inFolder = (name: string, folder: string): string | null =>
  name.startsWith(folder) && name.endsWith('.json') ? name.slice(folder.length, -'.json'.length) : null;

/** A later Bard's, which this one must not write over. */
const isNewer = (text: string | null): boolean => {
  const raw = read(text);
  return isDict(raw) && typeof raw.schemaVersion === 'number' && raw.schemaVersion > 1;
};

function readPlace(text: string | null | undefined, bookId: string): ProgressRecord | null {
  const r = read(text);
  if (!isDict(r) || r.schemaVersion !== 1 || r.bookId !== bookId) return null;
  const isPlace = [r.bookPositionMs, r.partOffsetMs, r.speed].every(Number.isFinite) && typeof r.partFileId === 'string';
  const isSigned = [r.updatedAt, r.deviceId, r.deviceName].every((t) => typeof t === 'string') && typeof r.finished === 'boolean';
  if (!isPlace || !isSigned || (r.pendingConflict !== undefined && !Array.isArray(r.pendingConflict))) return null;
  return r as unknown as ProgressRecord;
}

/** By the listening; a mark made without any is told by when it was written. */
function isLater(a: ProgressRecord, b: ProgressRecord): boolean {
  const heard = (r: ProgressRecord): number => Math.max(...[listenedAtOf(r), ...(r.pendingConflict ?? []).map((e) => e.listenedAt)].map(timeOf));
  return heard(a) !== heard(b) ? heard(a) > heard(b) : timeOf(a.updatedAt) > timeOf(b.updatedAt);
}

/** `here`: this device's own copy, which counts when Drive has lost the book. */
function place(bookId: string, kept: string, there: string | null, here: ProgressRecord | undefined): string | null {
  const old = readPlace(kept, bookId);
  if (!old) return null;
  const now = readPlace(there, bookId);
  if (now) return isLater(old, now) ? kept : null;
  return here && !isLater(old, here) ? JSON.stringify(here) : kept;
}

const marksOf = (text: string | null | undefined): Marks | 'newer' | null => parseMarks(read(text));

function bookmarksIn(text: string | null): Bookmark[] {
  const raw = read(text);
  const all = isDict(raw) && Array.isArray(raw.bookmarks) ? (raw.bookmarks as unknown[]) : [];
  return all.filter((b): b is Bookmark => isDict(b) && typeof b.id === 'string' && Number.isFinite(b.bookPositionMs) && typeof b.createdAt === 'string');
}

function overrides(text: string | null): Overrides {
  const raw = read(text);
  const ids = (list: unknown): string[] => (Array.isArray(list) ? list.filter((id) => typeof id === 'string') : []);
  return isDict(raw) ? { schemaVersion: 1, split: ids(raw.split), merge: ids(raw.merge) } : { schemaVersion: 1, split: [], merge: [] };
}

/** Of each book the later word, or of each thing said of it when those have a time each. */
function laterWords(kept: string, there: string | null): string | null {
  const books = (text: string | null): Record<string, unknown> => {
    const raw = read(text);
    return isDict(raw) && isDict(raw.books) ? raw.books : {};
  };
  const atOf = (word: unknown): number | null => (isDict(word) && typeof word.at === 'string' ? timeOf(word.at) : null);
  const later = (now: unknown, old: unknown): unknown => {
    const [mine, theirs] = [atOf(now), atOf(old)];
    if (theirs !== null) return mine === null || theirs > mine ? old : now;
    if (mine !== null || !isDict(old)) return now;
    return merged(isDict(now) ? now : {}, old);
  };
  const merged = (now: Record<string, unknown>, old: Record<string, unknown>): Record<string, unknown> => {
    const news = Object.entries(old).map(([key, word]) => [key, later(Object.hasOwn(now, key) ? now[key] : undefined, word)] as const);
    return { ...now, ...Object.fromEntries(news.filter(([, word]) => word !== undefined)) };
  };
  const now = books(there);
  const all = merged(now, books(kept));
  return JSON.stringify(all) === JSON.stringify(now) ? null : JSON.stringify({ schemaVersion: 1, books: all });
}

/** The changed text, or null when it says the same. */
const changed = (next: string, now: string | null): string | null => (next === now ? null : next);

/** What a status had still to tell Hardcover then, it must not tell now. */
function withoutTodo(link: Link): Link {
  const { todo: _then, ...fields } = link.fields;
  return { ...link, fields };
}

export interface Around {
  /** This device's own copy of a place. */
  here?: ProgressRecord;
  /** What is said of the statistics, in Drive and in the backup together. */
  marks?: Marks;
}

/** For any file but the settings and the pictures, which `restorePlan` sees to. `there`: null when Drive has none. */
export function joined(name: string, kept: string, there: string | null, { here, marks = NO_MARKS }: Around = {}): string | null {
  if (isNewer(there)) return null;
  let id = inFolder(name, 'progress/');
  if (id) return place(id, kept, there, here);

  id = inFolder(name, 'bookmarks/');
  if (id) {
    const now = mergeBookmarks(bookmarksIn(there), []);
    const all = mergeBookmarks(now, bookmarksIn(kept));
    return all.length > 0 && JSON.stringify(all) !== JSON.stringify(now) ? JSON.stringify({ schemaVersion: 1, bookmarks: all }) : null;
  }

  id = inFolder(name, 'edits/');
  if (id) {
    const [old, now] = [parseEdits(kept), there === null ? null : parseEdits(there)];
    if (!old || old === 'newer' || old.bookId !== id || now === 'newer') return null;
    return now ? changed(JSON.stringify(mergeEdits(now, old)), JSON.stringify(now)) : JSON.stringify(old);
  }

  id = inFolder(name, 'hardcover/');
  if (id) {
    const [old, now] = [parseLink(kept), there === null ? null : parseLink(there)];
    if (!old || old === 'newer' || old.bookId !== id || now === 'newer') return null;
    const mine = withoutTodo(old);
    return now ? changed(JSON.stringify(mergeLinks(now, mine)), JSON.stringify(now)) : JSON.stringify(mine);
  }

  id = inFolder(name, 'explain/');
  if (id) {
    const [old, now] = [parseExplained(kept, id), there === null ? null : parseExplained(there, id)];
    if (!old || old === 'newer' || now === 'newer') return null;
    return now ? changed(JSON.stringify(mergeExplained(now, old)), JSON.stringify(mergeExplained(now, now))) : JSON.stringify(old);
  }

  if (name === MARKS_FILE) {
    const [old, now] = [marksOf(kept), marksOf(there)];
    if (!old || old === 'newer' || now === 'newer') return null;
    return changed(JSON.stringify(joinMarks(now ?? NO_MARKS, old)), JSON.stringify(joinMarks(now ?? NO_MARKS, NO_MARKS)));
  }

  if (inFolder(name, 'stats/')) {
    const [old, now] = [parseLog(kept), there === null ? null : parseLog(there)];
    if (!old || old === 'newer' || now === 'newer') return null;
    const all = joinLogs({ ...old, rows: old.rows.filter((r) => !isGone(marks, r)) }, now ?? NO_LOG);
    return all.rows.length > 0 ? changed(logText(all), now && logText(joinLogs(now, NO_LOG))) : null;
  }

  if (name === 'hidden.json') {
    const [old, now] = [parseHidden(kept), there === null ? null : parseHidden(there)];
    if (!old || old === 'newer' || now === 'newer') return null;
    return changed(JSON.stringify(mergeHidden(now ?? NONE_HIDDEN, old)), JSON.stringify(now ?? NONE_HIDDEN));
  }

  if (name === UP_NEXT_FILE || name === READINGS_FILE || name === SOUND_FILE || name === EDGES_FILE || name === FOUND_FILE || name === PAIRS_FILE || name === SETTLED_FILE || name === 'tried.json') return isNewer(kept) ? null : laterWords(kept, there);

  if (name === 'overrides.json') {
    const [old, now] = [overrides(kept), overrides(there)];
    const add = (mine: string[], theirs: string[], other: string[]): string[] => [...mine, ...theirs.filter((o) => !mine.includes(o) && !other.includes(o))];
    return changed(JSON.stringify({ schemaVersion: 1, split: add(now.split, old.split, now.merge), merge: add(now.merge, old.merge, now.split) }), JSON.stringify(now));
  }

  // A font, or what a later part of Bard keeps: as it was, where there is none.
  return there === null ? kept : null;
}

/** The backup's where these are still as Bard comes, and its folders beside the ones chosen now. Null: nothing to change. */
export function joinedSettings(kept: string, now: Settings): Settings | null {
  const old = read(kept);
  if (!isDict(old) || old.schemaVersion !== 1) return null;
  const next: Settings = { ...now };
  for (const name of Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>) {
    const usual = DEFAULT_SETTINGS[name];
    if (now[name] === usual && typeof old[name] === typeof usual) Object.assign(next, { [name]: old[name] });
  }
  const chosen = rootIdsOf(now);
  const folders = [...new Set([...chosen, ...rootIdsOf(old as Pick<Settings, 'libraryRootId' | 'libraryRootIds'>)])];
  const all = folders.length > chosen.length ? withRoots(next, folders) : next;
  return JSON.stringify(all) === JSON.stringify({ ...now }) ? null : all;
}

// ---- all of them

/** Whose contents have to be read to know what is new in the backup. The others are the same whenever they are there. */
export const mustRead = (name: string): boolean => !name.startsWith(EDIT_COVERS) && !name.startsWith('fonts/') && name !== SETTINGS_FILE;

export interface Now {
  /** All names in Drive's folder. */
  names: ReadonlySet<string>;
  /** What is in those of the backup's files that are there, and `mustRead`. */
  texts: Record<string, string>;
  /** This device's own places, by book. */
  places: Record<string, ProgressRecord>;
}

/** What to write, by name, pictures before what names them. Without the settings. */
export function restorePlan({ files }: Backup, { names, texts, places }: Now): Map<string, string> {
  const thereOf = (name: string): string | null => texts[name] ?? null;
  const [old, now] = [marksOf(files[MARKS_FILE]), marksOf(thereOf(MARKS_FILE))];
  const marks = joinMarks(old && old !== 'newer' ? old : NO_MARKS, now && now !== 'newer' ? now : NO_MARKS);
  const pictures = new Map<string, string>();
  const rest = new Map<string, string>();
  for (const [name, kept] of Object.entries(files)) {
    if (name === SETTINGS_FILE || name.startsWith(EDIT_COVERS)) continue;
    if (!mustRead(name) && (names.has(name) || names.has(name.replace(/\.json$/, '.gone')))) continue;
    const there = thereOf(name);
    const bookId = inFolder(name, 'progress/');
    const next = joined(name, kept, there, { marks, ...(bookId && places[bookId] ? { here: places[bookId] } : {}) });
    if (next !== null) rest.set(name, next);
    if (!inFolder(name, 'edits/')) continue;
    const edits = parseEdits(next ?? there ?? 'null');
    const picture = EDIT_COVERS + (edits && edits !== 'newer' ? editedCover(edits) : '');
    if (files[picture] !== undefined && !names.has(picture)) pictures.set(picture, files[picture]);
  }
  return new Map([...pictures, ...rest]);
}

const some = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

/** What these files are to the listener: a line each. */
export function toldOf(names: Iterable<string>): string[] {
  const books = { progress: new Set<string>(), bookmarks: new Set<string>(), edits: new Set<string>(), hardcover: new Set<string>(), explain: new Set<string>() };
  let fonts = 0;
  let [stats, tried, hidden, upNext, readings, sound, edges, pairs, chapters, settings, other] = [false, false, false, false, false, false, false, false, false, false, false];
  for (const name of names) {
    const folder = name.slice(0, name.indexOf('/') + 1);
    // `<book>!details`, `<book>!audio`, and `<book>-<time>.jpg` of a picture.
    const id = name.slice(folder.length).replace(/(-\d+\.jpg|\.json)$/, '').replace(/!\w+$/, '');
    if (folder === 'progress/') books.progress.add(id);
    else if (folder === 'bookmarks/') books.bookmarks.add(id);
    else if (folder === 'edits/' || folder === EDIT_COVERS) books.edits.add(id);
    else if (folder === 'hardcover/') books.hardcover.add(id);
    else if (folder === 'explain/') books.explain.add(id);
    else if (folder === 'fonts/') fonts++;
    else if (folder === 'stats/' || name === MARKS_FILE) stats = true;
    else if (name === 'hidden.json') hidden = true;
    else if (name === 'tried.json') tried = true;
    else if (name === UP_NEXT_FILE) upNext = true;
    else if (name === READINGS_FILE) readings = true;
    else if (name === SOUND_FILE) sound = true;
    else if (name === EDGES_FILE) edges = true;
    else if (name === PAIRS_FILE) pairs = true;
    else if (name === FOUND_FILE) chapters = true;
    else if (name === SETTINGS_FILE) settings = true;
    else other = true;
  }
  const of = (what: string, { size }: Set<string>): string[] => (size > 0 ? [`${what} ${some(size, 'book')}`] : []);
  return [
    ...of('Your place in', books.progress),
    ...of('Bookmarks in', books.bookmarks),
    ...of('Your edits to', books.edits),
    ...(stats ? ['Statistics'] : []),
    ...(readings ? ['When you read books before'] : []),
    ...of('Hardcover status of', books.hardcover),
    ...of('Explanations in', books.explain),
    ...(upNext ? ['Up next'] : []),
    ...(sound ? ['Sound settings of single books'] : []),
    ...(edges ? ['Openings and credits to skip'] : []),
    ...(pairs ? ['Audiobooks paired with ebooks'] : []),
    ...(chapters ? ['Chapters found in audiobooks'] : []),
    ...(tried ? ['Books you only try'] : []),
    ...(hidden ? ['Hidden books'] : []),
    ...(fonts > 0 ? [some(fonts, 'font file')] : []),
    ...(settings ? ['Settings and library folders'] : []),
    ...(other ? ['Lists and other choices'] : []),
  ];
}
