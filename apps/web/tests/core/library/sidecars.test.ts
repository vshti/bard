import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import {
  mergeBookMeta,
  parseChapterMarkers,
  parseM4bChapters,
  parseMetadataJson,
  parseOpf,
  pickAuthor,
} from '../../../src/core/library/sidecars';

const fixture = (name: string): string =>
  readFileSync(fileURLToPath(new URL(`../../fixtures/sidecars/${name}`, import.meta.url)), 'utf8');

test('parseMetadataJson: title, author, series', () => {
  const m = parseMetadataJson(fixture('metadata.json'));
  expect(m.title).toBe('The Alloy of Law');
  expect(m.author).toBe('Brandon Sanderson');
  expect(m.narrator).toBe('Michael Kramer');
  expect(m.series).toBe('Mistborn');
  expect(m.seriesIndex).toBe(4);
});

test('parseOpf: creator and spine order', () => {
  const m = parseOpf(fixture('metadata.opf'));
  expect(m.author).toBe('Brandon Sanderson');
  expect(m.title).toBe('The Alloy of Law (Unabridged)');
  expect(m.readingOrder).toEqual(['ch2', 'ch3', 'ch1']);
});

test('JSON beats OPF', () => {
  const merged = mergeBookMeta({
    fileName: 'The Alloy of Law (GraphicAudio)',
    opf: parseOpf(fixture('metadata.opf')),
    json: parseMetadataJson(fixture('metadata.json')),
  });
  expect(merged.title).toBe('The Alloy of Law'); // from JSON, not the OPF or the filename
  expect(merged.author).toBe('Brandon Sanderson');
});

test('merge precedence: filename < OPF < JSON < probe < embedded', () => {
  const merged = mergeBookMeta({
    fileName: 'File Name',
    opf: { title: 'OPF Title', author: 'OPF Author', readingOrder: [] },
    json: { title: 'JSON Title' },
    embeddedTitle: 'Embedded Title',
  });
  expect(merged.title).toBe('Embedded Title');

  const noEmbedded = mergeBookMeta({
    fileName: 'File Name',
    probe: { title: 'Probe Title' },
    json: { title: 'JSON Title' },
  });
  expect(noEmbedded.title).toBe('Probe Title');
});

test('pickAuthor: single cleaned entry wins', () => {
  expect(pickAuthor(['Brandon Sanderson [GraphicAudio]'], 'Fallback')).toBe('Brandon Sanderson');
});

test('pickAuthor: list-like entries join', () => {
  expect(pickAuthor(['Jim Butcher and Somebody Else'], 'Fallback')).toBe('Jim Butcher and Somebody Else');
  expect(pickAuthor(['A', 'B & C'], 'Fallback')).toBe('A, B & C');
  expect(pickAuthor(['et al person', 'Zed'], 'Fallback')).toBe('et al person, Zed');
});

test('pickAuthor: falls back otherwise', () => {
  expect(pickAuthor(['Alice', 'Bob'], 'Fallback')).toBe('Fallback');
  expect(pickAuthor([], 'Fallback')).toBe('Fallback');
  expect(pickAuthor(['[GraphicAudio]'], 'Fallback')).toBe('Fallback');
});

/** Build a synthetic M4B byte stream: ftyp atom + udta{chpl{...}}. */
function buildSyntheticM4b(): Uint8Array {
  const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
  const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const u16 = (n: number): number[] => [(n >>> 8) & 255, n & 255];
  const atom = (type: string, payload: number[]): number[] => [...u32(payload.length + 8), ...ascii(type), ...payload];

  const timescale = 1000;
  const chapters: Array<[id: number, time: number, title: string]> = [
    [1, 0, 'Prologue'],
    [2, 5000, 'Chapter 1'],
    [3, 12000, 'Chapter 2'],
  ];
  const chplPayload = [
    ...u32(0), // reserved
    ...u16(timescale),
    ...u16(0x0000), // language (unused here)
    ...u16(chapters.length + 1), // next chapter id
  ];
  for (const [id, time, title] of chapters) {
    chplPayload.push(...u32(id), ...u32(time), ...u32(0), ...ascii(title), 0);
  }
  const bytes = [...atom('ftyp', [...ascii('M4A '), ...u32(0), ...ascii('M4A '), ...ascii('mp42')]), ...atom('udta', atom('chpl', chplPayload))];
  return new Uint8Array(bytes);
}

test('parseM4bChapters: chapter count and first marker', () => {
  const chs = parseM4bChapters(buildSyntheticM4b());
  expect(chs).toHaveLength(3);
  expect(chs[0].title).toBe('Prologue');
  expect(chs.map((c) => c.startMs)).toEqual([0, 5000, 12000]);
  expect(parseM4bChapters(new Uint8Array([1, 2, 3, 4]))).toEqual([]);
});

test('parseChapterMarkers: natural order', () => {
  const m = parseChapterMarkers(fixture('chapters.json'));
  expect(m.map((x) => x.title)).toEqual(['Chapter 1', 'Chapter 2', 'Chapter 10']);

  // Equal timestamps tie-break naturally (2 before 10).
  const tied = parseChapterMarkers(
    JSON.stringify({
      markers: [
        { t: 0, title: 'Part 10' },
        { t: 0, title: 'Part 2' },
        { t: 0, title: 'Part 1' },
      ],
    }),
  );
  expect(tied.map((x) => x.title)).toEqual(['Part 1', 'Part 2', 'Part 10']);
});