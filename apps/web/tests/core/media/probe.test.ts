/**
 * Range-based media probe (plan Task 6 + Addendum A5).
 *
 * The file-backed RangeReader reads exact ranges and counts every byte the
 * probe asks for, so `bytesRead` is a meaningful measurement: the chapters
 * and duration must come from a handful of small reads (mp4 header, the moov
 * atom at the END of chapters.m4b, the Xing/ID3 headers), never from walking
 * the whole file.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import type { RangeReader } from '../../../src/core/media/rangeReader';
import { probe } from '../../../src/core/media/probe';

const AUDIO_DIR = fileURLToPath(new URL('../../fixtures/audio/', import.meta.url));

/** Reads exact ranges from an in-memory copy of a fixture file and counts bytes. */
class FileRangeReader implements RangeReader {
  bytesRead = 0;

  constructor(private readonly data: Uint8Array) {}

  get size(): number {
    return this.data.length;
  }

  static async open(name: string): Promise<FileRangeReader> {
    const data = await readFile(`${AUDIO_DIR}${name}`);
    return new FileRangeReader(data);
  }

  async read(offset: number, length: number): Promise<Uint8Array> {
    if (offset >= this.data.length) return new Uint8Array(0);
    const end = Math.min(offset + length, this.data.length);
    this.bytesRead += end - offset;
    return this.data.slice(offset, end);
  }
}

test('chapters.m4b: three chapters at 0/60s/120s, duration within 50 ms, reads under 10% of the file', async () => {
  const reader = await FileRangeReader.open('chapters.m4b');
  const result = await probe(reader, 'm4b');
  expect(result.chapters).toEqual([
    { title: 'One', startMs: 0 },
    { title: 'Two', startMs: 60000 },
    { title: 'Three', startMs: 120000 },
  ]);
  expect(result.durationMs).not.toBeNull();
  expect(Math.abs(result.durationMs! - 180000)).toBeLessThanOrEqual(50);
  // moov sits at the end of the file; reading it must not mean reading mdat.
  expect(reader.bytesRead).toBeLessThan(reader.size / 10);
});

test('vbr-xing.mp3: duration from the Xing header, within 0.5 s', async () => {
  const reader = await FileRangeReader.open('vbr-xing.mp3');
  const result = await probe(reader, 'mp3');
  expect(result.durationMs).not.toBeNull();
  expect(Math.abs(result.durationMs! - 180000)).toBeLessThanOrEqual(500);
});

test('cbr-no-xing.mp3: duration estimated from bitrate x size, within 2 s', async () => {
  const reader = await FileRangeReader.open('cbr-no-xing.mp3');
  const result = await probe(reader, 'mp3');
  expect(result.durationMs).not.toBeNull();
  expect(Math.abs(result.durationMs! - 180000)).toBeLessThanOrEqual(2000);
});

test('id3-chap.mp3: chapters from ID3v2 CHAP frames', async () => {
  const reader = await FileRangeReader.open('id3-chap.mp3');
  const result = await probe(reader, 'mp3');
  expect(result.chapters).toEqual([
    { title: 'One', startMs: 0 },
    { title: 'Two', startMs: 60000 },
    { title: 'Three', startMs: 120000 },
  ]);
});

test('no-chapters.m4b: empty chapter list and no throw', async () => {
  const reader = await FileRangeReader.open('no-chapters.m4b');
  const result = await probe(reader, 'm4b');
  expect(result.chapters).toEqual([]);
});

test('garbage.m4b: null duration, empty chapters and tags, no throw', async () => {
  const reader = await FileRangeReader.open('garbage.m4b');
  const result = await probe(reader, 'm4b');
  expect(result).toEqual({ durationMs: null, chapters: [], tags: {} });
});

test('truncated chapters.m4b: empty result and no throw', async () => {
  const full = await readFile(`${AUDIO_DIR}chapters.m4b`);
  const reader = new FileRangeReader(full.subarray(0, 1024));
  const result = await probe(reader, 'm4b');
  expect(result).toEqual({ durationMs: null, chapters: [], tags: {} });
});