/** Plan 5: the reader's own books on hardcover.app. Bard adds and changes there, and never deletes. */
import { textOf } from '../covers/ask';
import { listOf, numberOf, objectOf } from './catalog';
import { HardcoverError, type Ask } from './client';
import { isStatus, READ, READING, type Edition, type Format, type Match, type Shelf, type Status } from './types';

export interface Account {
  id: number;
  name: string;
}

export async function whoAmI(ask: Ask): Promise<Account> {
  const { me } = await ask<{ me?: unknown }>('query BardMe { me { id username } }');
  const user = objectOf(Array.isArray(me) ? me[0] : me);
  const id = numberOf(user.id);
  if (id === undefined) throw new HardcoverError('refused', 'Hardcover did not say who is signed in');
  return { id, name: textOf(user.username) || 'you' };
}

interface Read {
  id: number;
  startedOn: string | null;
  finishedOn: string | null;
  editionId: number | null;
  pages: number;
  seconds: number;
  edition: Pick<Edition, 'format' | 'pages' | 'seconds'> | null;
}

export interface Entry {
  id: number;
  status: Status | null;
  editionId: number | null;
  rating?: number;
  /** The newest first. */
  reads: Read[];
}

const FIELDS = `id status_id edition_id rating user_book_reads {
  id started_at finished_at edition_id progress_pages progress_seconds edition { pages audio_seconds reading_format_id } }`;
const FORMATS: Record<number, Format> = { 1: 'physical', 2: 'audio', 4: 'ebook' };

/** Undefined for what is no number of stars. */
export function starsOf(v: unknown): number | undefined {
  const stars = typeof v === 'string' ? Number(v) : v;
  return typeof stars === 'number' && stars >= 0.5 && stars <= 5 ? stars : undefined;
}

export const dayOf = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d\d-\d\d/.test(v) ? v.slice(0, 10) : null);

function readOf(raw: unknown): Read | null {
  const r = objectOf(raw);
  const id = numberOf(r.id);
  if (id === undefined) return null;
  const e = objectOf(r.edition);
  return {
    id,
    startedOn: dayOf(r.started_at),
    finishedOn: dayOf(r.finished_at),
    editionId: numberOf(r.edition_id) ?? null,
    pages: numberOf(r.progress_pages) ?? 0,
    seconds: numberOf(r.progress_seconds) ?? 0,
    edition: r.edition ? { format: FORMATS[numberOf(e.reading_format_id) ?? 0] ?? null, pages: numberOf(e.pages), seconds: numberOf(e.audio_seconds) } : null,
  };
}

function entryOf(raw: unknown): Entry | null {
  const e = objectOf(raw);
  const id = numberOf(e.id);
  if (id === undefined) return null;
  const reads = listOf(e.user_book_reads)
    .map(readOf)
    .filter((r) => r !== null)
    .sort((a, b) => b.id - a.id);
  return { id, status: isStatus(e.status_id) ? e.status_id : null, editionId: numberOf(e.edition_id) ?? null, rating: starsOf(e.rating), reads };
}

export async function findEntry(ask: Ask, userId: number, bookId: number): Promise<Entry | null> {
  const { user_books } = await ask<{ user_books?: unknown }>(
    `query BardEntry($user: Int!, $book: Int!) { user_books(where: { user_id: { _eq: $user }, book_id: { _eq: $book } }, limit: 1) { ${FIELDS} } }`,
    { user: userId, book: bookId },
  );
  return entryOf(listOf(user_books)[0]);
}

export const openRead = (e: Entry): Read | undefined => e.reads.find((r) => !r.finishedOn);
const lastRead = (e: Entry): Read | undefined => e.reads.find((r) => r.finishedOn);

/** What an entry says, in Bard's words. */
export function shelfOf(e: Entry): Shelf | null {
  if (e.status === null) return null;
  const read = e.status === READ ? lastRead(e) : openRead(e);
  return {
    status: e.status,
    ...(read?.startedOn ? { startedOn: read.startedOn } : {}),
    ...(e.status === READ && read?.finishedOn ? { finishedOn: read.finishedOn } : {}),
    ...(e.rating ? { rating: e.rating } : {}),
  };
}

/**
 * Puts the book there as `shelf` says. The same again changes nothing, so it may be tried again after an answer that
 * was lost: a status starts or ends a reading there only when it is another one than before.
 */
export async function putShelf(ask: Ask, userId: number, match: Match, shelf: Shelf): Promise<Entry> {
  const { status, startedOn, finishedOn, guessed = [], rating } = shelf;
  const editionId = match.edition?.id;
  let entry = await findEntry(ask, userId, match.id);
  const openId = entry && openRead(entry)?.id;
  /** A guessed start says nothing about a reading that is there already. */
  const begun = openId && guessed.includes('startedOn') ? undefined : startedOn;
  // Reading again after Read is a new reading; reading on is not.
  const isThere = entry?.status === status && (status === READING ? !!openRead(entry) : status === READ ? !!lastRead(entry) : true);
  const isRated = rating === undefined || entry?.rating === rating;
  if (!isThere || !isRated || (editionId && entry?.editionId !== editionId)) {
    const object = {
      ...(isThere ? {} : { status_id: status }),
      ...(editionId ? { edition_id: editionId } : {}),
      ...(isRated ? {} : { rating }),
      ...(!isThere && status === READING && begun ? { user_date: begun } : {}),
      ...(!isThere && status === READ && finishedOn ? { user_date: finishedOn } : {}),
      ...(!isThere && status === READ && begun ? { user_start_date: begun } : {}),
    };
    const answer = entry
      ? await ask<{ update_user_book?: unknown }>(
          `mutation BardUpdate($id: Int!, $object: UserBookUpdateInput!) { update_user_book(id: $id, object: $object) { error user_book { ${FIELDS} } } }`,
          { id: entry.id, object },
        ).then((d) => d.update_user_book)
      : await ask<{ insert_user_book?: unknown }>(
          `mutation BardAdd($object: UserBookCreateInput!) { insert_user_book(object: $object) { error user_book { ${FIELDS} } } }`,
          { object: { book_id: match.id, ...object } },
        ).then((d) => d.insert_user_book);
    entry = entryOf(objectOf(answer).user_book) ?? (await findEntry(ask, userId, match.id));
  }
  if (!entry) throw new HardcoverError('refused', 'Hardcover did not keep the book');
  if (status !== READING && status !== READ) return entry;

  // The one that went on, also when the answer came too early to show that it has ended.
  const read = status === READING ? openRead(entry) : ((!isThere && entry.reads.find((r) => r.id === openId)) || lastRead(entry));
  /** A guess fills a gap, and never takes the place of a day that is there. */
  const counts = (name: 'startedOn' | 'finishedOn'): boolean => !read?.[name] || !guessed.includes(name);
  const dates = {
    ...(startedOn && read?.startedOn !== startedOn && counts('startedOn') ? { started_at: startedOn } : {}),
    ...(status === READ && finishedOn && read?.finishedOn !== finishedOn && counts('finishedOn') ? { finished_at: finishedOn } : {}),
  };
  const edition = editionId && read?.editionId !== editionId ? { edition_id: editionId } : {};
  if (read) {
    if (Object.keys({ ...dates, ...edition }).length === 0) return entry;
    await ask(
      `mutation BardRead($id: Int!, $object: DatesReadInput!) { update_user_book_read(id: $id, object: $object) { error user_book_read { id } } }`,
      { id: read.id, object: { ...dates, ...edition } },
    );
  } else {
    if (Object.keys(dates).length === 0) return entry;
    await ask(
      `mutation BardAddRead($entry: Int!, $object: DatesReadInput!) { insert_user_book_read(user_book_id: $entry, user_book_read: $object) { error user_book_read { id } } }`,
      { entry: entry.id, object: { ...dates, ...edition } },
    );
  }
  return (await findEntry(ask, userId, match.id)) ?? entry;
}

export interface Reached {
  /** 0 to 1. */
  fraction: number;
  /** Of an audiobook: how much of it was heard. */
  seconds?: number;
}
export interface Sent {
  /** `sent`; `behind`: Hardcover is further on; `elsewhere`: it isn't being read there; `no-length`: it doesn't say how long this version is. */
  result: 'sent' | 'behind' | 'elsewhere' | 'no-length';
  entry: Entry | null;
}

/** What `reached` is in the measure of this version. Never its end: that would mark the book read. */
export function measured(reached: Reached, edition: Pick<Edition, 'format' | 'pages' | 'seconds'> | null): { progress_seconds: number } | { progress_pages: number } | null {
  const { format, pages, seconds } = edition ?? { format: null };
  const part = (total: number): number => Math.max(0, Math.min(Math.round(reached.fraction * total), total - 1));
  if (format === 'audio' || (format === null && !pages)) {
    if (seconds) return { progress_seconds: part(seconds) };
    return reached.seconds === undefined ? null : { progress_seconds: Math.floor(reached.seconds) };
  }
  return pages ? { progress_pages: part(pages) } : null;
}

/** How far a reading is there. Null: that can't be told. */
function fractionOf({ pages, seconds, edition }: Read): number | null {
  if (!pages && !seconds) return 0;
  if (seconds && edition?.seconds) return seconds / edition.seconds;
  return pages && edition?.pages ? pages / edition.pages : null;
}

/** `back`: also when Hardcover is further on. */
export async function putProgress(ask: Ask, userId: number, match: Match, reached: Reached, back = false): Promise<Sent> {
  const entry = await findEntry(ask, userId, match.id);
  const read = entry && openRead(entry);
  if (!entry || entry.status !== READING) return { result: 'elsewhere', entry };
  const object = measured(reached, match.edition ?? read?.edition ?? null);
  if (!object) return { result: 'no-length', entry };
  if (!read) {
    await ask(
      `mutation BardAddRead($entry: Int!, $object: DatesReadInput!) { insert_user_book_read(user_book_id: $entry, user_book_read: $object) { error user_book_read { id } } }`,
      { entry: entry.id, object: { ...object, ...(match.edition ? { edition_id: match.edition.id } : {}) } },
    );
    return { result: 'sent', entry };
  }
  const change = match.edition && read.editionId !== match.edition.id ? { edition_id: match.edition.id } : {};
  const before = 'progress_pages' in object ? read.pages : read.seconds;
  const now = 'progress_pages' in object ? object.progress_pages : object.progress_seconds;
  const there = fractionOf(read);
  // In another version the numbers say something else, so the parts of the whole are compared.
  if (!back && ('edition_id' in change ? there === null || reached.fraction < there : now < before)) return { result: 'behind', entry };
  if (now !== before || 'edition_id' in change) {
    await ask(
      `mutation BardProgress($id: Int!, $object: DatesReadInput!) { update_user_book_read(id: $id, object: $object) { error user_book_read { id } } }`,
      { id: read.id, object: { ...object, ...change } },
    );
  }
  return { result: 'sent', entry };
}
