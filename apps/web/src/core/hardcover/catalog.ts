/** Plan 5: finding books and their versions on hardcover.app. */
import { textOf } from '../covers/ask';
import type { Ask } from './client';
import type { Edition, Format, FoundBook } from './types';

type Json = Record<string, unknown>;
export const objectOf = (v: unknown): Json => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Json) : {});
export const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** An id or a count. The search gives ids as text. */
export function numberOf(v: unknown): number | undefined {
  const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
  return typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

/** The page may load pictures from Hardcover alone. */
export function imageOf(v: unknown): string | undefined {
  const { url } = objectOf(v);
  if (typeof url !== 'string' || !URL.canParse(url)) return undefined;
  const { protocol, hostname, href } = new URL(url);
  return protocol === 'https:' && hostname.endsWith('.hardcover.app') ? href : undefined;
}

/** Without what isn't known. */
export function known<T extends object>(o: { [K in keyof T]: T[K] | undefined }): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== '')) as T;
}

const FOUND = 12;

function foundOf(hit: unknown): FoundBook | null {
  const d = objectOf(objectOf(hit).document);
  const id = numberOf(d.id);
  if (id === undefined) return null;
  return known<FoundBook>({
    id,
    title: textOf(d.title) || 'Untitled',
    author: textOf(listOf(d.author_names)[0]),
    year: numberOf(d.release_year),
    slug: slugOf(d.slug),
    imageUrl: imageOf(d.image),
    hasAudio: d.has_audiobook === true || undefined,
    hasEbook: d.has_ebook === true || undefined,
  });
}

/** It goes into an address. */
export const slugOf = (v: unknown): string | undefined => (typeof v === 'string' && /^[\w-]{1,200}$/.test(v) ? v : undefined);

export async function searchBooks(ask: Ask, words: string, signal?: AbortSignal): Promise<FoundBook[]> {
  const { search } = await ask<{ search?: { results?: unknown } }>(
    `query BardSearch($words: String!, $count: Int!) { search(query: $words, query_type: "Book", per_page: $count, page: 1) { results error } }`,
    { words: words.trim().slice(0, 200), count: FOUND },
    signal,
  );
  return listOf(objectOf(search?.results).hits)
    .map(foundOf)
    .filter((b) => b !== null);
}

const FORMATS: Record<number, Format> = { 1: 'physical', 2: 'audio', 4: 'ebook' };
export const EDITION_FIELDS = 'id title pages audio_seconds release_year reading_format_id cached_image language { language } publisher { name }';

export function editionOf(raw: unknown): Edition | null {
  const e = objectOf(raw);
  const id = numberOf(e.id);
  if (id === undefined) return null;
  return {
    ...known<Omit<Edition, 'format'>>({
      id,
      title: textOf(e.title),
      seconds: numberOf(e.audio_seconds),
      pages: numberOf(e.pages),
      year: numberOf(e.release_year),
      publisher: textOf(objectOf(e.publisher).name),
      language: textOf(objectOf(e.language).language),
      imageUrl: imageOf(e.cached_image),
    }),
    format: FORMATS[numberOf(e.reading_format_id) ?? 0] ?? null,
  };
}

/** The most used first. */
export async function editionsOf(ask: Ask, bookId: number, signal?: AbortSignal): Promise<Edition[]> {
  const { editions } = await ask<{ editions?: unknown }>(
    `query BardEditions($book: Int!) { editions(where: { book_id: { _eq: $book } }, order_by: { users_count: desc }, limit: 100) { ${EDITION_FIELDS} } }`,
    { book: bookId },
    signal,
  );
  return listOf(editions)
    .map(editionOf)
    .filter((e) => e !== null);
}

/** So much another recording of the same text may differ in length. */
const SAME_LENGTH = 0.02;

/**
 * The version to propose: of the book's own kind, and an audiobook's nearest in length. A list is in the order of how
 * many readers have each, so among equals the first counts.
 */
export function likelyEdition(editions: Edition[], book: { isAudio: boolean; seconds?: number }): Edition | null {
  const ofKind = editions.filter((e) => e.format === (book.isAudio ? 'audio' : 'ebook'));
  const { seconds } = book;
  if (book.isAudio && seconds) {
    const off = (e: Edition): number => (e.seconds ? Math.abs(e.seconds - seconds) / seconds : Infinity);
    const best = [...ofKind].sort((a, b) => (off(a) === off(b) ? 0 : off(a) - off(b)))[0];
    const near = ofKind.find((e) => off(e) <= SAME_LENGTH);
    return near ?? best ?? null;
  }
  return ofKind[0] ?? null;
}
