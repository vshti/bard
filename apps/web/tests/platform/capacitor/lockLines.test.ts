import { writable } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { UnreadableError } from '../../../src/app/reading';
import { tellLockLines } from '../../../src/platform/capacitor/lockLines';
import { controllerState } from '../../../src/ui/stores/app';
import { lockLines } from '../../../src/ui/stores/playerPrefs';

type Ctx = Parameters<typeof tellLockLines>[0];
const line = (index: number, file: number, beginMs: number, endMs: number) => ({ index, file, beginMs, endMs, units: 1, place: { chapter: 0, unit: index } });
const SENTENCES = [line(0, 0, 0, 900.4), line(1, 0, 1000, 1900), line(2, 1, 0, 800)];
const WORDS = ['One.', 'Two.', 'Three.'];
const all = { count: 3, sentence: (i: number) => SENTENCES[i] ?? null };

const spoken = writable<unknown>(null);
const allWords = vi.fn(async (_: string) => WORDS);
/** The audiobook that the ebook is paired with. */
let voice: string | undefined;
const ctx = {
  books: {
    voiceOf: () => voice,
    soundKey: (id: string) => `sound of ${id}`,
    rawBook: (id: string) =>
      id === 'ebook' ? { id, kind: 'ebook', parts: [], epub: { fileId: 'e' } } : { id, parts: [{ fileId: 'f1' }, { fileId: 'f2' }] },
  },
  reading: { narrationOf: async () => ({ ...all, parts: { parts: [{ fileId: 'e!a' }, { fileId: 'e!b' }] } }), allWords },
  spoken: { now: spoken },
} as unknown as Ctx;

let there: { book: string; key: string; files: unknown[] } | null;
const native = {
  hasLines: vi.fn(async ({ bookId, key }: { bookId: string; key: string }) => ({ has: there?.book === bookId && there.key === key })),
  putLines: vi.fn(async ({ lines }: { lines: string }) => void (there = JSON.parse(lines))),
};
const play = (bookId: string | null): void => controllerState.set(bookId === null ? null : ({ bookId } as never));
const rest = (): Promise<unknown> => vi.advanceTimersByTimeAsync(0);
let stop: () => void;

beforeEach(() => {
  vi.useFakeTimers();
  there = null;
  voice = undefined;
  play(null);
  spoken.set(null);
  lockLines.set(true);
  stop = tellLockLines(ctx, native);
});
afterEach(() => {
  stop();
  play(null);
  lockLines.set(false);
  vi.clearAllMocks();
  vi.useRealTimers();
});

const written = (count: number, toMs: number | null) => ({
  bookId: 'audio', whole: toMs === null, mended: false,
  text: { ...all, count, heardTo: (file: number) => (file === 0 ? toMs : 0), wordsOf: (s: Array<{ index: number }>) => s.map(({ index }) => WORDS[index]) },
});

test('the words of an audiobook go once they are written down, and again when there are more', async () => {
  play('audio');
  await rest();
  expect(native.putLines).not.toHaveBeenCalled();
  spoken.set(written(1, 900));
  await rest();
  expect(there!.files).toEqual([{ id: 'f1', toMs: 900, begin: [0], end: [900], text: ['One.'] }, { id: 'f2', toMs: 0, begin: [], end: [], text: [] }]);
  spoken.set(written(3, null));
  await rest();
  expect(there!.files[1]).toMatchObject({ text: ['Three.'] });
  expect(there!.files[0]).toMatchObject({ toMs: null });
});

test('those of a narrated ebook go once, also after a restart', async () => {
  play('ebook');
  await rest();
  expect(there!.files).toEqual([{ id: 'e!a', toMs: null, begin: [0, 1000], end: [900, 1900], text: ['One.', 'Two.'] }, { id: 'e!b', toMs: null, begin: [0], end: [800], text: ['Three.'] }]);
  stop();
  stop = tellLockLines(ctx, native);
  await rest();
  expect(allWords).toHaveBeenCalledOnce();
});

test('nothing goes unless the listener wants it', async () => {
  lockLines.set(false);
  play('ebook');
  await rest();
  expect(native.hasLines).not.toHaveBeenCalled();
  lockLines.set(true);
  await rest();
  expect(there!.book).toBe('ebook');
});

test('without a connection it is tried again, a damaged book is not', async () => {
  allWords.mockRejectedValueOnce(new UnreadableError('offline'));
  play('ebook');
  await vi.advanceTimersByTimeAsync(31_000);
  expect(there!.book).toBe('ebook');
  there = null;
  play(null);
  await rest();
  stop();
  stop = tellLockLines(ctx, native);
  allWords.mockClear().mockRejectedValue(new UnreadableError('damaged'));
  play('ebook');
  await vi.advanceTimersByTimeAsync(90_000);
  expect(allWords).toHaveBeenCalledOnce();
  allWords.mockResolvedValue(WORDS);
});

test('an ebook that is paired with another audiobook gets its lines anew', async () => {
  for (const [its, times] of [['one', 1], ['one', 1], ['two', 2]] as const) {
    voice = its;
    play('ebook');
    await rest();
    play(null);
    expect(native.putLines).toHaveBeenCalledTimes(times);
  }
});
