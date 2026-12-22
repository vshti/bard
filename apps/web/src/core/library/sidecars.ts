import { XMLParser } from 'fast-xml-parser';
import type { BookChapter, BookMeta } from '../types';
import { naturalCompare } from './naturalSort';

/**
 * Sidecar metadata parsing (spec §8) and the metadata layering merge:
 * filename → parsed sidecar (metadata.opf, then metadata.json on top) →
 * probe → embedded title. Precedence per Addendum A3: overrides.json wins
 * over everything (handled by callers); metadata.json (ABS) beats metadata.opf.
 */

export interface RawMeta {
  title?: string;
  author?: string;
  narrator?: string;
  series?: string;
  seriesIndex?: number;
  description?: string;
}

export interface OpfMeta {
  title?: string;
  author?: string;
  description?: string;
  /** Spine order of manifest item ids (A3: spine order, not alphabetical). */
  readingOrder: string[];
}

export interface ProbeMeta {
  title?: string;
  author?: string;
  durationMs?: number;
}

export interface ChapterMarker {
  t: number;
  title: string;
}

export interface MergeInput {
  /** Filename without extension. */
  fileName: string;
  opf?: OpfMeta;
  json?: RawMeta;
  probe?: ProbeMeta;
  embeddedTitle?: string;
}

/**
 * Pick the display author (A3):
 * 1. exactly one entry after stripping bracketed tags like "[GraphicAudio]" → that one;
 * 2. any entry that looks like a list (`and`, `et al`, `&`, `,`) → the full joined list;
 * 3. otherwise → the fallback.
 */
export function pickAuthor(authors: string[], fallback: string): string {
  const cleaned = authors
    .map((a) => a.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((a) => a.length > 0);
  if (cleaned.length === 1) return cleaned[0];
  const listLike = /\band\b|et al|&|,/;
  if (cleaned.some((a) => listLike.test(a))) return cleaned.join(', ');
  return fallback;
}

function joinField(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  if (Array.isArray(v)) {
    const parts = v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
    if (parts.length > 0) return parts.join(', ');
  }
  return undefined;
}

/** Parse an ABS-style metadata.json. Invalid JSON yields an empty result (never throws). */
export function parseMetadataJson(text: string): RawMeta {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof data !== 'object' || data === null) return {};
  const d = data as Record<string, unknown>;
  const out: RawMeta = {};
  if (typeof d.title === 'string' && d.title.trim()) out.title = d.title.trim();
  const author = joinField(d.authors ?? d.author);
  if (author !== undefined) out.author = author;
  const narrator = joinField(d.narrators ?? d.narrator);
  if (narrator !== undefined) out.narrator = narrator;
  if (typeof d.series === 'string' && d.series.trim()) out.series = d.series.trim();
  if (typeof d.sequence === 'number') out.seriesIndex = d.sequence;
  else if (typeof d.seriesIndex === 'number') out.seriesIndex = d.seriesIndex;
  if (typeof d.description === 'string' && d.description.trim()) out.description = d.description.trim();
  return out;
}

function textOf(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim().length > 0) return v.trim();
  if (typeof v === 'object' && v !== null && '#text' in v) {
    const t = (v as Record<string, unknown>)['#text'];
    if (typeof t === 'string' && t.trim().length > 0) return t.trim();
  }
  return undefined;
}

function asArray(v: unknown): unknown[] {
  if (v === undefined || v === null) return [];
  return Array.isArray(v) ? v : [v];
}

/** Parse a metadata.opf (Audiobookshelf/ABS style): title, creator, description, spine order. */
export function parseOpf(text: string): OpfMeta {
  const out: OpfMeta = { readingOrder: [] };
  let doc: unknown;
  try {
    doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' }).parse(text);
  } catch {
    return out;
  }
  if (typeof doc !== 'object' || doc === null) return out;
  const root = doc as Record<string, unknown>;
  const pkg = (root['package'] ?? root['OPF']) as Record<string, unknown> | undefined;
  if (!pkg) return out;
  const md = (pkg['metadata'] ?? {}) as Record<string, unknown>;
  out.title = textOf(md['dc:title']);
  const creators = asArray(md['dc:creator']).map(textOf).filter((x): x is string => x !== undefined);
  if (creators.length > 0) out.author = creators.join(', ');
  out.description = textOf(md['dc:description']);
  const spine = (pkg['spine'] ?? pkg['Spine']) as Record<string, unknown> | undefined;
  for (const ref of asArray(spine?.['itemref'] ?? spine?.['dc:itemref'])) {
    if (typeof ref !== 'object' || ref === null) continue;
    const attrs = ref as Record<string, unknown>;
    const id = attrs['@_idref'] ?? attrs['idref'];
    if (typeof id === 'string' && id.length > 0) out.readingOrder.push(id);
  }
  return out;
}

function findAscii(bytes: Uint8Array, s: string): number {
  const target: number[] = [];
  for (let i = 0; i < s.length; i++) target.push(s.charCodeAt(i));
  outer: for (let i = 0; i + target.length <= bytes.length; i++) {
    for (let j = 0; j < target.length; j++) {
      if (bytes[i + j] !== target[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function u16be(bytes: Uint8Array, p: number): number {
  return (bytes[p] << 8) | bytes[p + 1];
}

function u32be(bytes: Uint8Array, p: number): number {
  return ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0;
}

/**
 * Parse QuickTime `chpl` chapter atoms out of an M4B byte range (A3: find the
 * `chpl` atom, parse the chapter track; startMs = start sample / sampleRate).
 * Returns [] when there is no chapter track. Byte-exactness against real
 * files is verified by the Task 6 spike.
 */
export function parseM4bChapters(bytes: Uint8Array): BookChapter[] {
  const idx = findAscii(bytes, 'chpl');
  if (idx < 4) return [];
  const size = u32be(bytes, idx - 4);
  if (size < 8) return [];
  const end = Math.min(idx - 4 + size, bytes.length);
  let p = idx + 4 + 4; // atom payload, skipping the 4 reserved bytes
  if (p + 6 > end) return [];
  const timescale = u16be(bytes, p);
  p += 2; // timescale
  p += 2; // language
  p += 2; // next chapter id
  const chapters: BookChapter[] = [];
  const decoder = new TextDecoder('utf-8');
  while (p + 12 <= end) {
    const time = u32be(bytes, p + 4);
    p += 12; // id, time, reserved
    const start = p;
    while (p < end && bytes[p] !== 0) p++;
    const title = decoder.decode(bytes.subarray(start, p));
    p += 1; // null terminator
    chapters.push({ title, startMs: timescale > 0 ? Math.round((time / timescale) * 1000) : 0 });
  }
  return chapters;
}

/**
 * Parse sidecar chapter markers for multi-part MP3 books.
 * Accepted shapes: `{ "markers": [ { "t": <ms>, "title": "..." }, ... ] }`
 * or a bare array. Sorted by timestamp, ties in natural order (A3).
 */
export function parseChapterMarkers(text: string): ChapterMarker[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(data) ? data : (data as Record<string, unknown> | null)?.['markers'];
  if (!Array.isArray(list)) return [];
  const markers: ChapterMarker[] = [];
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue;
    const e = entry as Record<string, unknown>;
    const t = typeof e['t'] === 'number' ? e['t'] : typeof e['startMs'] === 'number' ? e['startMs'] : 0;
    const title = typeof e['title'] === 'string' ? e['title'] : typeof e['name'] === 'string' ? e['name'] : '';
    markers.push({ t, title });
  }
  return markers.sort((a, b) => (a.t !== b.t ? a.t - b.t : naturalCompare(a.title, b.title)));
}

/**
 * Layer the metadata sources into one BookMeta (A3 precedence):
 * filename < metadata.opf < metadata.json < probe < embedded title.
 * Callers apply overrides.json on top (not handled here).
 */
export function mergeBookMeta(input: MergeInput): BookMeta {
  const { fileName, opf, json, probe, embeddedTitle } = input;
  const meta: BookMeta = {
    title: embeddedTitle ?? probe?.title ?? json?.title ?? opf?.title ?? fileName,
  };
  const authorCandidates = [json?.author, opf?.author]
    .filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
    .map((a) => a.trim());
  const unique = [...new Set(authorCandidates)];
  if (unique.length > 0) {
    const picked = pickAuthor(unique, '');
    if (picked) meta.author = picked;
  }
  if (json?.narrator) meta.narrator = json.narrator;
  if (json?.series) meta.series = json.series;
  if (json?.seriesIndex !== undefined) meta.seriesIndex = json.seriesIndex;
  const description = json?.description ?? opf?.description;
  if (description) meta.description = description;
  if (probe?.durationMs !== undefined) meta.durationMs = probe.durationMs;
  return meta;
}