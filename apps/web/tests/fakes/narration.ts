/** Plan 4.3: a narrated book without an EPUB: sentences of so many characters, one after another. */
import { Narration, type NarrationTable } from '../../src/core/reading/narration';
import type { Chapter } from '../../src/core/reading/units';

export interface FakeSentence {
  chapter: number;
  unit: number;
  units: number;
  file: number;
  begin: number;
  end: number;
}

export function fakeNarration(chapters: Chapter[], rows: FakeSentence[], contents: NarrationTable['contents'] = [{ title: 'One', sentence: 0 }]): Narration {
  const numbers = (of: (r: FakeSentence) => number): Uint32Array => Uint32Array.from(rows, of);
  const files = Math.max(...rows.map((r) => r.file)) + 1;
  return new Narration('E', {
    v: 1,
    chapters,
    audio: Array.from({ length: files }, (_, f) => ({ path: `a${f}.mp3`, durationMs: Math.max(...rows.filter((r) => r.file === f).map((r) => r.end)), at: 100 * f, packed: 100, size: 100, method: 0 as const })),
    chapter: numbers((r) => r.chapter),
    from: numbers((r) => r.unit),
    to: numbers((r) => r.unit + r.units),
    file: numbers((r) => r.file),
    begin: numbers((r) => r.begin),
    end: numbers((r) => r.end),
    contents,
  });
}

/** A foreword nobody speaks, then two chapters of 100 sentences: 50 characters and 4 s each, a file for each chapter. */
export function twoChapters(): Narration {
  const chapters: Chapter[] = [
    { path: 'f.xhtml', units: 2000 },
    { path: 'c1.xhtml', units: 5000 },
    { path: 'c2.xhtml', units: 5000 },
  ];
  const rows = Array.from({ length: 200 }, (_, i) => {
    const k = i % 100;
    const file = i < 100 ? 0 : 1;
    return { chapter: file + 1, unit: k * 50, units: 50, file, begin: k * 4000, end: k * 4000 + 4000 };
  });
  return fakeNarration(chapters, rows, [{ title: 'One', sentence: 0 }, { title: 'Two', sentence: 100 }]);
}
