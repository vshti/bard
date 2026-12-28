/**
 * The narration of an ebook as the native part keeps it (plan 4.5): what it needs to say where in the text a sound
 * is, and the other way round. `place/Narration.kt` reads it; `narration-place.json` has the cases both must pass.
 */
import type { Narration } from '../../core/reading/narration';
import { chapterFileId } from '../../core/reading/units';

/** `key`: which version of the book this is of. */
export function packNarration({ epubId, table, parts, count }: Narration, key: string): string {
  const rows = new DataView(new ArrayBuffer(count * 16));
  [table.chapter, table.from, table.file, table.begin].forEach((list, k) => {
    list.forEach((n, i) => rows.setUint32((k * count + i) * 4, n, true));
  });
  const bytes = new Uint8Array(rows.buffer);
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return JSON.stringify({
    v: 1,
    key,
    chapters: table.chapters.map((c) => ({ fileId: chapterFileId(epubId, c.path), units: c.units })),
    files: parts.parts.map((p) => p.fileId),
    count,
    rows: btoa(text),
  });
}
