/**
 * Book edits (plan 1.6 Task 1): how a book should look in Bard, kept apart
 * from the scanned library and the probed index and laid over them just
 * before they are shown. One record per edited book, synced as
 * `edits/<bookId>.json`. Pure functions; nothing here mutates its input.
 */
import { timeOf } from '../sync/records';
import type { BookMeta, Library, Series } from '../types';
import { sortBooks, sortSeries, sortTop } from './classify';
import type { IndexEntry } from './index';

/** One change. `reset` means "use the original again", and still beats older changes. */
export type Stamped<T> = { at: string } & ({ value: T } | { reset: true });

export interface SeriesRef {
  id: string;
  title: string;
}

export interface BookEdits {
  schemaVersion: 1;
  bookId: string;
  title?: Stamped<string>;
  /** '' = no author. */
  author?: Stamped<string>;
  /** null = None. */
  series?: Stamped<SeriesRef | null>;
  /** null = no number. */
  seriesIndex?: Stamped<number | null>;
  /** A file name in `edit-covers/`, without the folder: `<bookId>-<time>.jpg`. Shown by the cover code, not by the functions below. */
  cover?: Stamped<string>;
  /** `chapterKey` → name. */
  chapters?: Record<string, Stamped<string>>;
  /** Only in the record of `detailsId`. '' and [] = none. */
  description?: Stamped<string>;
  narrator?: Stamped<string>;
  genres?: Stamped<string[]>;
  moods?: Stamped<string[]>;
  /** null = none. */
  year?: Stamped<number | null>;
}

/** `null` resets. A key that is absent is left alone. */
export interface EditChange {
  title?: { value: string } | null;
  author?: { value: string } | null;
  series?: { value: SeriesRef | null } | null;
  seriesIndex?: { value: number | null } | null;
  cover?: { value: string } | null;
  chapters?: Record<string, { value: string } | null>;
  description?: { value: string } | null;
  narrator?: { value: string } | null;
  genres?: { value: string[] } | null;
  moods?: { value: string[] } | null;
  year?: { value: number | null } | null;
}

/** A chapter name applies only this close to its stored time, in the same file. */
const CHAPTER_TOLERANCE_MS = 1000;

/**
 * The last time a change may carry, read or written. Well before the last one
 * a Date can hold (8.64e15): a broken clock may write that, and nothing could
 * be stamped later.
 */
const LAST_MS = 8e15;

const AUDIO = '!audio';
const DETAILS = '!details';
/**
 * Plan 4.3 Task 8: a narrated ebook's cover for listening has an edits record of its own under this id, with only
 * `cover` in it: an older Bard would drop a field it doesn't know, and leaves a record alone.
 */
export const audioCoverId = (bookId: string): string => bookId + AUDIO;
/** The book of a cover's id. */
export const coverOwner = (id: string): string => (id.endsWith(AUDIO) ? id.slice(0, -AUDIO.length) : id);

/**
 * The pictures behind the book on Home, chosen by the user: a wide one and a tall one, each with a record of its own as
 * above, and only `cover` in it. Not a cover of its book (`coverOwner`): only Home asks for it.
 */
export type BackgroundSide = 'wide' | 'tall';
const SIDES: BackgroundSide[] = ['wide', 'tall'];
export const backgroundId = (bookId: string, side: BackgroundSide): string => `${bookId}!${side}`;

/** The file names of a book's backgrounds, in the folder of the covers. */
export type Backgrounds = Partial<Record<BackgroundSide, string>>;

/** By book id; only the books that have one. */
export function backgroundsOf(all: Record<string, BookEdits>): Record<string, Backgrounds> {
  const found: Record<string, Backgrounds> = {};
  for (const [id, edits] of Object.entries(all)) {
    const side = SIDES.find((s) => id.endsWith(`!${s}`));
    const name = side && editedCover(edits);
    if (name) (found[id.slice(0, -side.length - 1)] ??= {})[side] = name;
  }
  return found;
}

/**
 * What a book is about has a record of its own too, for the same reason: under this id, with `DETAIL_FIELDS` in it and
 * nothing else.
 */
export const detailsId = (bookId: string): string => bookId + DETAILS;
export const DETAIL_FIELDS = ['description', 'narrator', 'genres', 'moods', 'year'] as const;

/** A change to a book, by the records it goes to. */
export function splitChange(change: EditChange): { book: EditChange; details: EditChange | null } {
  const isDetail = ([name]: [string, unknown]): boolean => (DETAIL_FIELDS as readonly string[]).includes(name);
  const all = Object.entries(change);
  const details = all.filter(isDetail);
  return { book: Object.fromEntries(all.filter((e) => !isDetail(e))), details: details.length > 0 ? Object.fromEntries(details) : null };
}

/** Both records of a book as one, to show it by. */
export function editsOfBook(all: Record<string, BookEdits>, bookId: string): BookEdits | undefined {
  const own = Object.hasOwn(all, bookId) ? all[bookId] : undefined;
  const id = detailsId(bookId);
  const details = Object.hasOwn(all, id) ? all[id] : undefined;
  if (!details) return own;
  return { ...own, ...Object.fromEntries(DETAIL_FIELDS.flatMap((name) => (details[name] ? [[name, details[name]]] : []))), schemaVersion: 1, bookId };
}

/** An older Bard stored it, which drops the fields it doesn't know. */
export const isStripped = (e: BookEdits): boolean => e.bookId.endsWith(DETAILS) && !DETAIL_FIELDS.some((name) => e[name]);

/** The file name of the edited cover, or '' when the original counts. */
export function editedCover(edits: BookEdits | undefined): string {
  return edits?.cover && 'value' in edits.cover ? edits.cover.value : '';
}

// ------------------------------------------------------------------ the record

type Fields = Omit<BookEdits, 'schemaVersion' | 'bookId'>;

/** The record with its keys always in the same order, so equal edits are equal text. */
function record(bookId: string, f: Fields): BookEdits {
  return {
    schemaVersion: 1,
    bookId,
    ...(f.title && { title: f.title }),
    ...(f.author && { author: f.author }),
    ...(f.series && { series: plainSeries(f.series) }),
    ...(f.seriesIndex && { seriesIndex: f.seriesIndex }),
    ...(f.cover && { cover: f.cover }),
    ...(f.chapters && {
      chapters: Object.fromEntries(Object.entries(f.chapters).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    }),
    ...(f.description && { description: f.description }),
    ...(f.narrator && { narrator: f.narrator }),
    ...(f.genres && { genres: f.genres }),
    ...(f.moods && { moods: f.moods }),
    ...(f.year && { year: f.year }),
  };
}

/** Without extra keys and with the rest in one order. */
function plainSeries(s: Stamped<SeriesRef | null>): Stamped<SeriesRef | null> {
  return 'value' in s && s.value ? { at: s.at, value: { id: s.value.id, title: s.value.title } } : s;
}

type Check<T> = (v: unknown) => v is T;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText: Check<string> = (v): v is string => typeof v === 'string';
const isName: Check<string> = (v): v is string => isText(v) && v.trim() !== '';
const isSeries: Check<SeriesRef | null> = (v): v is SeriesRef | null =>
  v === null || (isObject(v) && isText(v.id) && v.id !== '' && isName(v.title));
const isNumber: Check<number | null> = (v): v is number | null =>
  v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0);
const isList: Check<string[]> = (v): v is string[] => Array.isArray(v) && v.every(isName);
const isCoverOf =
  (bookId: string): Check<string> =>
  (v): v is string =>
    isText(v) && coverTime(bookId, v) !== null;

/**
 * The time in a cover's file name, `<bookId>-<time>.jpg`. Null for anything
 * else, also a cover of another book: replaced covers get deleted by this name.
 */
export function coverTime(bookId: string, name: string): number | null {
  const start = `${bookId}-`;
  const m = name.startsWith(start) && !/[/\\]/.test(name) && /^(\d+)\.jpg$/.exec(name.slice(start.length));
  return m ? Number(m[1]) : null;
}

/** A chapter key's parts, or null when it isn't one. */
function splitKey(key: string): { fileId: string; offsetMs: number } | null {
  const m = /^(.*)@(\d+)$/s.exec(key);
  return m && { fileId: m[1], offsetMs: Number(m[2]) };
}

/** An ISO time with its zone, as UTC text; null when unusable or later than `LAST_MS`. */
function readTime(at: unknown): string | null {
  if (!isText(at) || !/^(\d{4}|[+-]\d{6})-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(at)) return null;
  const t = Date.parse(at);
  return t <= LAST_MS ? new Date(t).toISOString() : null; // NaN compares false
}

function readStamped<T>(raw: unknown, valid: Check<T>): Stamped<T> | undefined {
  if (!isObject(raw)) return undefined;
  const at = readTime(raw.at);
  if (at === null) return undefined;
  if (raw.reset === true) return { at, reset: true };
  return valid(raw.value) ? { at, value: raw.value } : undefined;
}

/**
 * Reads `edits/<bookId>.json`. Malformed fields and chapters are dropped.
 * `null` = unreadable; `'newer'` = written by a newer Bard, never overwrite it.
 * Whether `bookId` is the expected one is for the caller to check.
 */
export function parseEdits(text: string): BookEdits | 'newer' | null {
  let d: unknown;
  try {
    d = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(d)) return null;
  if (typeof d.schemaVersion === 'number' && d.schemaVersion > 1) return 'newer';
  if (d.schemaVersion !== 1 || !isText(d.bookId) || d.bookId === '') return null;

  const chapters: Array<[string, Stamped<string>]> = [];
  for (const [key, raw] of isObject(d.chapters) ? Object.entries(d.chapters) : []) {
    const name = splitKey(key) && readStamped(raw, isName);
    if (name) chapters.push([key, name]);
  }
  return record(d.bookId, {
    title: readStamped(d.title, isName),
    author: readStamped(d.author, isText),
    series: readStamped(d.series, isSeries),
    seriesIndex: readStamped(d.seriesIndex, isNumber),
    cover: readStamped(d.cover, isCoverOf(d.bookId)),
    chapters: chapters.length > 0 ? Object.fromEntries(chapters) : undefined,
    description: readStamped(d.description, isText),
    narrator: readStamped(d.narrator, isText),
    genres: readStamped(d.genres, isList),
    moods: readStamped(d.moods, isList),
    year: readStamped(d.year, isNumber),
  });
}

/**
 * `current` with `change` made at `now`, or just after the value it replaces
 * when that is later: a slow clock must not lose the change. A blank chapter
 * name resets it. Throws a RangeError for a value `parseEdits` would drop.
 */
export function changeEdits(current: BookEdits | undefined, bookId: string, change: EditChange, now: Date): BookEdits {
  const stamp = <T>(
    old: Stamped<T> | undefined,
    next: { value: T } | null | undefined,
    valid: Check<T>,
    what: string,
  ): Stamped<T> | undefined => {
    if (next === undefined) return old;
    if (next !== null && !valid(next.value)) throw new RangeError(`edit: unusable ${what}`);
    const ms = Math.min(old ? Math.max(now.getTime(), timeOf(old.at) + 1) : now.getTime(), LAST_MS);
    const at = new Date(ms).toISOString();
    return next === null ? { at, reset: true } : { at, value: next.value };
  };

  let chapters = current?.chapters;
  if (change.chapters) {
    const all = new Map(Object.entries(chapters ?? {}));
    for (const [key, next] of Object.entries(change.chapters)) {
      if (!splitKey(key)) throw new RangeError('edit: unusable chapter key');
      const name = next && next.value.trim() === '' ? null : next;
      const stamped = stamp(all.get(key), name, isName, 'chapter name');
      if (stamped) all.set(key, stamped);
    }
    if (all.size > 0) chapters = Object.fromEntries(all);
  }
  return record(bookId, {
    title: stamp(current?.title, change.title, isName, 'title'),
    author: stamp(current?.author, change.author, isText, 'author'),
    series: stamp(current?.series, change.series, isSeries, 'series'),
    seriesIndex: stamp(current?.seriesIndex, change.seriesIndex, isNumber, 'number'),
    cover: stamp(current?.cover, change.cover, isCoverOf(bookId), 'cover'),
    chapters,
    description: stamp(current?.description, change.description, isText, 'description'),
    narrator: stamp(current?.narrator, change.narrator, isText, 'narrator'),
    genres: stamp(current?.genres, change.genres, isList, 'genres'),
    moods: stamp(current?.moods, change.moods, isList, 'moods'),
    year: stamp(current?.year, change.year, isNumber, 'year'),
  });
}

/** Whether `a` beats `b`: the later one, else the greater text, so every device picks the same. */
function beats(a: Stamped<unknown>, b: Stamped<unknown>): boolean {
  const ta = timeOf(a.at);
  const tb = timeOf(b.at);
  return ta !== tb ? ta > tb : JSON.stringify(a) > JSON.stringify(b);
}

function newer<T>(a: Stamped<T> | undefined, b: Stamped<T> | undefined): Stamped<T> | undefined {
  if (!a || !b) return a ?? b;
  return beats(b, a) ? b : a;
}

/** Both records of one book as one: field by field and chapter by chapter, the newer change. */
export function mergeEdits(a: BookEdits, b: BookEdits): BookEdits {
  let chapters: BookEdits['chapters'];
  if (a.chapters || b.chapters) {
    const all = new Map(Object.entries(a.chapters ?? {}));
    for (const [key, name] of Object.entries(b.chapters ?? {})) all.set(key, newer(all.get(key), name)!);
    chapters = Object.fromEntries(all);
  }
  return record(a.bookId, {
    title: newer(a.title, b.title),
    author: newer(a.author, b.author),
    series: newer(a.series, b.series),
    seriesIndex: newer(a.seriesIndex, b.seriesIndex),
    cover: newer(a.cover, b.cover),
    chapters,
    description: newer(a.description, b.description),
    narrator: newer(a.narrator, b.narrator),
    genres: newer(a.genres, b.genres),
    moods: newer(a.moods, b.moods),
    year: newer(a.year, b.year),
  });
}

/** The edited value, or undefined when the original counts (no edit, or a reset). */
function edited<T>(s: Stamped<T> | undefined): { value: T } | undefined {
  return s && 'value' in s ? s : undefined;
}

// ------------------------------------------------------------------ one book

/**
 * The file a chapter starts in and its time within that file. A start on the
 * border of two files belongs to the later one, as in `Timeline.locate`, but
 * a start past the end is not clamped, so such chapters stay apart.
 */
function chapterPlace(entry: IndexEntry, chapterIndex: number): { fileId: string; offsetMs: number } {
  const { startMs } = entry.chapters[chapterIndex];
  let fileId = '';
  let partStart = 0;
  let acc = 0;
  for (const part of entry.parts) {
    if (acc > startMs) break;
    fileId = part.fileId;
    partStart = acc;
    acc += part.durationMs;
  }
  return { fileId, offsetMs: Math.max(0, Math.round(startMs - partStart)) };
}

/** `<fileId>@<offsetMs rounded>`: a chapter by its audio, not by its number. */
export function chapterKey(entry: IndexEntry, chapterIndex: number): string {
  const { fileId, offsetMs } = chapterPlace(entry, chapterIndex);
  return `${fileId}@${offsetMs}`;
}

/**
 * The stored change that counts for each chapter, by `chapterKey`. A change
 * belongs to the chapter nearest to its time, and a chapter takes the nearest
 * of its changes (the newer at the same distance). Resets take part, so a
 * reset isn't undone by an older name stored a little further off.
 */
function chapterChanges(entry: IndexEntry, stored: Record<string, Stamped<string>>): Map<string, Stamped<string>> {
  const offsets = new Map<string, number[]>();
  entry.chapters.forEach((_, i) => {
    const { fileId, offsetMs } = chapterPlace(entry, i);
    const list = offsets.get(fileId);
    if (list) list.push(offsetMs);
    else offsets.set(fileId, [offsetMs]);
  });

  const best = new Map<string, { distance: number; change: Stamped<string> }>();
  for (const [key, change] of Object.entries(stored)) {
    const place = splitKey(key);
    if (!place) continue;
    let nearest = 0;
    let distance = Infinity;
    for (const offset of offsets.get(place.fileId) ?? []) {
      const d = Math.abs(offset - place.offsetMs);
      if (d < distance) {
        nearest = offset;
        distance = d;
      }
    }
    if (distance > CHAPTER_TOLERANCE_MS) continue;
    const target = `${place.fileId}@${nearest}`;
    const rival = best.get(target);
    if (!rival || distance < rival.distance || (distance === rival.distance && beats(change, rival.change))) {
      best.set(target, { distance, change });
    }
  }
  return new Map([...best].map(([key, b]) => [key, b.change]));
}

/**
 * A book without chapters has one named after it (`buildChapters`), and that
 * one follows an edited title. Its name while the title isn't edited, or null
 * for a book with chapters of its own. `fileTitle` as in `applyToEntry`.
 */
export function chapterNamedAfterBook(raw: IndexEntry, fileTitle: string): string | null {
  const only = raw.chapters.length === 1 ? raw.chapters[0].title : null;
  return only === raw.meta.title || only === fileTitle ? only : null;
}

/** The name an edit gives each chapter; undefined where there is none. */
export function editedNames(raw: IndexEntry, edits: BookEdits | undefined): Array<string | undefined> {
  const changes = edits?.chapters && chapterChanges(raw, edits.chapters);
  return raw.chapters.map((_, i) => changes && edited(changes.get(chapterKey(raw, i)))?.value);
}

/**
 * The index entry as it should show: names only, never times, parts or ids.
 * `fileTitle` is the scanned book's title, which the metadata's may differ from.
 */
export function applyToEntry(raw: IndexEntry, edits: BookEdits | undefined, fileTitle = raw.meta.title): IndexEntry {
  const meta: BookMeta = { ...raw.meta };
  const title = edited(edits?.title);
  const author = edited(edits?.author);
  const series = edited(edits?.series);
  const seriesIndex = edited(edits?.seriesIndex);
  if (title) meta.title = title.value;
  if (author) {
    if (author.value.trim() !== '') meta.author = author.value;
    else delete meta.author;
  }
  if (series) {
    if (series.value) meta.series = series.value.title;
    else delete meta.series;
  }
  if (seriesIndex) {
    if (seriesIndex.value !== null) meta.seriesIndex = seriesIndex.value;
    else delete meta.seriesIndex;
  }
  // Also when it is none: then what others say of the book doesn't take its place.
  for (const name of DETAIL_FIELDS) {
    const to = edited<unknown>(edits?.[name]);
    if (to) Object.assign(meta, { [name]: to.value });
  }

  const follows = title !== undefined && chapterNamedAfterBook(raw, fileTitle) !== null;
  const names = editedNames(raw, edits);
  const chapters = raw.chapters.map((chapter, i) => ({
    ...chapter,
    title: names[i] ?? (follows ? meta.title : chapter.title),
  }));
  return { ...raw, meta, chapters };
}

// ------------------------------------------------------------------ the library

/**
 * The library as it should show, given edits by book id: titles, numbers and
 * series, sorted by the scan's own rules. A series that isn't there any more
 * is made at the top level; one left with no books beneath it is dropped.
 */
export function applyToLibrary(raw: Library, edits: Record<string, BookEdits>): Library {
  // Maps, because series ids come from Drive: an id may be any text, `__proto__` too.
  const books = new Map(Object.entries(raw.books).map(([id, b]) => [id, { ...b }]));
  const series = new Map(
    Object.entries(raw.series).map(([id, s]): [string, Series] => [
      id,
      { ...s, bookIds: [...s.bookIds], childSeriesIds: [...s.childSeriesIds] },
    ]),
  );

  const moved = new Set<string>();
  const made = new Map<string, Stamped<SeriesRef | null>>();
  for (const [id, book] of books) {
    const e = Object.hasOwn(edits, id) ? edits[id] : undefined;
    const title = edited(e?.title);
    const seriesIndex = edited(e?.seriesIndex);
    const target = edited(e?.series);
    if (title) book.title = title.value;
    if (seriesIndex) book.seriesIndex = seriesIndex.value;
    if (!target) continue;
    const ref = target.value;
    const seriesId = ref?.id ?? null;
    if (seriesId === book.seriesId) continue;
    book.seriesId = seriesId;
    moved.add(id);
    if (!ref) continue;
    // Two books may have stored different titles for one missing series: the newest counts.
    const change = e!.series!;
    const before = made.get(ref.id);
    if (!series.has(ref.id) || (before && beats(change, before))) {
      made.set(ref.id, change);
      series.set(ref.id, { id: ref.id, title: ref.title, parentSeriesId: null, bookIds: [], childSeriesIds: [] });
    }
  }

  for (const s of series.values()) s.bookIds = s.bookIds.filter((id) => !moved.has(id));
  for (const id of moved) {
    const seriesId = books.get(id)!.seriesId;
    if (seriesId !== null) series.get(seriesId)!.bookIds.push(id);
  }

  // Keep every series with books, and all the series around it.
  const kept = new Set<string>();
  for (const s of series.values()) {
    if (s.bookIds.length === 0) continue;
    for (let at: Series | undefined = s; at && !kept.has(at.id); ) {
      kept.add(at.id);
      at = at.parentSeriesId === null ? undefined : series.get(at.parentSeriesId);
    }
  }
  for (const id of [...series.keys()]) if (!kept.has(id)) series.delete(id);

  const present = <T>(ids: string[], from: Map<string, T>): T[] =>
    ids.map((id) => from.get(id)).filter((x): x is T => x !== undefined);
  for (const s of series.values()) {
    s.bookIds = sortBooks(present(s.bookIds, books)).map((b) => b.id);
    s.childSeriesIds = sortSeries(present(s.childSeriesIds, series)).map((c) => c.id);
  }
  const top: Library['top'] = raw.top.filter((t) => (t.type === 'book' ? books.has(t.id) && !moved.has(t.id) : series.has(t.id)));
  for (const id of moved) if (books.get(id)!.seriesId === null) top.push({ type: 'book', id });
  for (const id of made.keys()) top.push({ type: 'series', id });

  const out = { books: Object.fromEntries(books), series: Object.fromEntries(series) };
  return { ...raw, ...out, top: sortTop(top, out.books, out.series) };
}
