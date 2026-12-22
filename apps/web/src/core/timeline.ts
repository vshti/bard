/**
 * Book timeline (plan Task 7 + Addendum A6).
 *
 * A multi-part book plays as one continuous "book time" in milliseconds;
 * the timeline maps that onto (part, offset) pairs and answers "which
 * chapter am I in". Mapping uses prefix sums plus binary search.
 */
import type { PartChapter } from './media/probe';
import type { BookChapter } from './types';

/**
 * Flattens per-part chapters into one sorted book-level list.
 *
 * - Parts with embedded chapters contribute their chapters at the part offset.
 * - A part without embedded chapters contributes a single `Part N` chapter
 *   at its offset (A6), unless the whole book is a single part with no
 *   chapters anywhere, in which case the book title is the only chapter.
 */
export function buildChapters(
  parts: Array<{ durationMs: number; chapters: PartChapter[] }>,
  bookTitle: string,
): BookChapter[] {
  const chapters: BookChapter[] = [];
  const anyEmbedded = parts.some((part) => part.chapters.length > 0);
  let offsetMs = 0;
  parts.forEach((part, index) => {
    if (part.chapters.length > 0) {
      for (const chapter of part.chapters) {
        chapters.push({ title: chapter.title, startMs: offsetMs + chapter.startMs });
      }
    } else if (parts.length === 1 && !anyEmbedded) {
      chapters.push({ title: bookTitle, startMs: 0 });
    } else {
      chapters.push({ title: `Part ${index + 1}`, startMs: offsetMs });
    }
    offsetMs += part.durationMs;
  });
  if (chapters.length === 0) chapters.push({ title: bookTitle, startMs: 0 });
  return chapters;
}

export class Timeline {
  readonly totalMs: number;
  /** Prefix sums: partStarts[i] is the book time at which part i starts. */
  private readonly partStarts: number[];
  /** Sorted start times of chapters, mirroring `chapters`. */
  private readonly chapterStarts: number[];

  constructor(
    private readonly parts: Array<{ fileId: string; durationMs: number }>,
    private readonly chapters: BookChapter[],
  ) {
    this.partStarts = [];
    let acc = 0;
    for (const part of parts) {
      this.partStarts.push(acc);
      acc += part.durationMs;
    }
    this.totalMs = acc;
    this.chapterStarts = chapters.map((chapter) => chapter.startMs);
  }

  /**
   * Maps book time to (part, offset), clamped to [0, totalMs]. A part
   * boundary belongs to the next part — locate(part 0's end) returns part 1
   * at offset 0 — except totalMs itself, which sits at the last part's end.
   */
  locate(bookMs: number): { partIndex: number; offsetMs: number } {
    if (this.parts.length === 0) return { partIndex: 0, offsetMs: 0 };
    const clamped = Math.min(Math.max(bookMs, 0), this.totalMs);
    // Largest i with partStarts[i] <= clamped.
    let lo = 0;
    let hi = this.parts.length - 1;
    let partIndex = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.partStarts[mid] <= clamped) {
        partIndex = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return { partIndex, offsetMs: clamped - this.partStarts[partIndex] };
  }

  /** Maps (part, offset) back to book time; partIndex is clamped to the last part. */
  toBookMs(partIndex: number, offsetMs: number): number {
    if (this.parts.length === 0) return 0;
    const clamped = Math.min(Math.max(partIndex, 0), this.parts.length - 1);
    return this.partStarts[clamped] + offsetMs;
  }

  /**
   * The chapter containing bookMs (clamped to [0, totalMs]). Chapters must
   * be sorted by startMs with the first at 0 — buildChapters' output.
   * endMs is the next chapter's start, or totalMs for the last chapter.
   */
  chapterAt(bookMs: number): {
    index: number;
    chapter: BookChapter;
    startMs: number;
    endMs: number;
  } {
    if (this.chapters.length === 0) {
      throw new RangeError('Timeline.chapterAt: the timeline has no chapters');
    }
    const clamped = Math.min(Math.max(bookMs, 0), this.totalMs);
    // Largest i with chapterStarts[i] <= clamped.
    let lo = 0;
    let hi = this.chapters.length - 1;
    let index = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.chapterStarts[mid] <= clamped) {
        index = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    const chapter = this.chapters[index];
    const endMs = index + 1 < this.chapters.length ? this.chapterStarts[index + 1] : this.totalMs;
    return { index, chapter, startMs: chapter.startMs, endMs };
  }
}