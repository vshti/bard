/**
 * Plan 1.3 Task 3: progress maths for the book and chapter scrubbers.
 * Pure functions — no DOM, no stores, no side effects.
 */

/**
 * Fraction of the book elapsed (0..1). Returns 0 when `totalMs <= 0`.
 * Clamped to [0, 1] for any input.
 */
export function bookFraction(bookMs: number, totalMs: number): number {
  if (totalMs <= 0) return 0;
  return Math.min(Math.max(bookMs / totalMs, 0), 1);
}

/**
 * Fractions of every chapter start except the first, sorted, inside (0,1).
 * Returns an empty array when `totalMs <= 0` or fewer than 2 chapters.
 */
export function chapterTicks(
  chapters: { startMs: number }[],
  totalMs: number,
): number[] {
  if (totalMs <= 0 || chapters.length < 2) return [];
  return chapters
    .slice(1) // skip the first chapter (always at fraction 0)
    .map((c) => c.startMs / totalMs)
    .filter((f) => f > 0 && f < 1)
    .sort((a, b) => a - b);
}

/**
 * Book-time ms for a given fraction of the book. Clamped to [0, totalMs],
 * rounded to whole ms. Returns 0 when `totalMs <= 0`.
 */
export function bookMsAt(fraction: number, totalMs: number): number {
  if (totalMs <= 0) return 0;
  const clamped = Math.min(Math.max(fraction, 0), 1);
  return Math.round(clamped * totalMs);
}

/**
 * Start and end ms of the chapter at `index`. The last chapter ends at
 * `totalMs`. Out-of-range indices clamp to the first or last chapter.
 */
export function chapterBounds(
  chapters: { startMs: number }[],
  index: number,
  totalMs: number,
): { startMs: number; endMs: number } {
  if (chapters.length === 0) return { startMs: 0, endMs: 0 };
  const i = Math.min(Math.max(index, 0), chapters.length - 1);
  const startMs = chapters[i].startMs;
  const endMs = i + 1 < chapters.length ? chapters[i + 1].startMs : totalMs;
  return { startMs, endMs };
}