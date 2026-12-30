import { expect, test } from 'vitest';
import { joined, headFrame, mp3Of } from '../../fixtures/mp3';
import { mp3Length } from '../../../src/core/media/mp3';
import { probe } from '../../../src/core/media/probe';
import { shareAt } from '../../../src/core/media/uneven';

function readerOf(data: Uint8Array) {
  const seen = { bytes: 0, reads: 0 };
  return {
    seen,
    size: data.length,
    read: async (offset: number, length: number) => {
      const piece = data.slice(offset, offset + length);
      seen.bytes += piece.length;
      seen.reads++;
      return piece;
    },
  };
}

/** Within 1.5%, as not all of it is read. */
const isAbout = (ms: number, real: number): boolean => Math.abs(ms - real) < real * 0.015;

test('one bit rate: the size tells, and little is read', async () => {
  const reader = readerOf(mp3Of([600, 64]));
  expect(await mp3Length(reader)).toEqual({ durationMs: expect.closeTo(600_000, -3) });
  expect(reader.seen.bytes).toBeLessThan(100_000);
});

test('changing bit rates: the real length, and where its times are', async () => {
  // The first frames alone would say about 1500 s.
  const data = mp3Of([100, 32], [200, 128], [300, 64]);
  const length = await mp3Length(readerOf(data));
  if (!length || length === 'told' || !length.uneven) throw new Error('not uneven');
  expect(isAbout(length.durationMs, 600_000)).toBe(true);
  expect(length.uneven.guessMs).toBeGreaterThan(1_000_000);
  const bytes = 100 * 32 + 200 * 128 + 300 * 64;
  for (const [second, before] of [[50, 50 * 32], [200, 100 * 32 + 100 * 128], [450, 100 * 32 + 200 * 128 + 150 * 64]] as const) {
    expect(shareAt(length.uneven, second * 1000)).toBeCloseTo(before / bytes, 1.5);
  }
});

test('a long file is read in pieces, 3 MB at most', async () => {
  const reader = readerOf(mp3Of(...Array.from({ length: 60 }, (_, i): [number, number] => [60, i % 2 ? 128 : 64])));
  const length = await mp3Length(reader);
  expect(reader.size).toBeGreaterThan(40_000_000);
  expect(reader.seen.bytes).toBeLessThan(3_300_000);
  expect(length).toMatchObject({ uneven: {} });
});

test('a tag before the sound is no sound', async () => {
  const tag = new Uint8Array(10 + 5 * 128);
  tag.set([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 5, 0]);
  expect(await mp3Length(readerOf(joined([tag, mp3Of([60, 64])])))).toEqual({ durationMs: expect.closeTo(60_000, -2) });
});

test.each(['Xing', 'Info'])('a file that says it itself is asked no further: %s', async (word) => {
  expect(await mp3Length(readerOf(joined([headFrame(64, word), mp3Of([60, 64], [60, 128])])))).toBe('told');
});

test('one that says only half of it is measured', async () => {
  const length = await mp3Length(readerOf(joined([headFrame(64, 'Xing', 1), mp3Of([60, 64], [60, 128])])));
  expect(isAbout((length as { durationMs: number }).durationMs, 120_000)).toBe(true);
});

test('what is no MP3 has no length', async () => {
  expect(await mp3Length(readerOf(new Uint8Array(5000)))).toBeNull();
  expect(await mp3Length(readerOf(new Uint8Array(0)))).toBeNull();
  expect(await mp3Length(readerOf(new Uint8Array([0x49, 0x44, 0x33])))).toBeNull();
});

test('the probe goes by it, though the first frames look like one bit rate', async () => {
  const result = await probe(readerOf(mp3Of([100, 32], [200, 128], [300, 64])), 'mp3');
  expect(isAbout(result.durationMs!, 600_000)).toBe(true);
  expect(result.uneven?.durationMs).toBe(result.durationMs);
});
