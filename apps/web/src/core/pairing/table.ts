/** The table of an ebook whose voice is an audiobook beside it: as `buildNarration` makes it of one with a voice inside. */
import { tableOf, type AudioFile, type NarrationTable } from '../reading/narration';
import type { Chapter, TextPlace } from '../reading/units';
import type { Line } from '../spoken/record';
import { align, type ChapterText } from './align';

/** Another number, and every device puts its pairs together anew. */
const MADE_BY = 1;
/** Of an audiobook, by `soundKeyOf`. */
export const tableKeyOf = (soundKey: string): string => `${MADE_BY} ${soundKey}`;

export interface SoundFile {
  fileId: string;
  size: number;
  ext: string;
  durationMs: number;
  /** What was heard in it. */
  lines: Line[];
}

/** A name as a sound inside the ebook would have it. */
const pathOf = ({ fileId, ext }: Pick<SoundFile, 'fileId' | 'ext'>): string => `${pathStart(fileId)}${ext}`;
export const pathStart = (fileId: string): string => `paired/${fileId}.`;

/** All files of the audiobook, also one without a word of the book. Null: it is another book. */
export function pairedTable(input: { chapters: Chapter[]; texts: Array<ChapterText | null>; sounds: SoundFile[]; toc: Array<{ title: string; place: TextPlace }>; of: string }): NarrationTable | null {
  const { chapters, texts, sounds, toc, of } = input;
  const found = align(chapters, texts, sounds.map((s) => ({ path: pathOf(s), durationMs: s.durationMs, lines: s.lines })), toc);
  if (!found) return null;
  const audio = sounds.map((s): AudioFile => ({ path: pathOf(s), durationMs: s.durationMs, at: 0, packed: s.size, size: s.size, method: 0, of: s.size, fileId: s.fileId }));
  return { ...tableOf(chapters, found.rows, audio, found.contents), of };
}

/** The lengths as they are known now: they can have been guessed when the table was made. */
export function withLengths(table: NarrationTable, parts: ReadonlyArray<{ fileId: string; durationMs: number }>): NarrationTable {
  const known = new Map(parts.map((p) => [p.fileId, p.durationMs]));
  const audio = table.audio.map((a) => ({ ...a, durationMs: known.get(a.fileId ?? '') ?? a.durationMs }));
  return { ...table, audio };
}
