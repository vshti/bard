/**
 * Where the scenes of an audiobook begin: at its chapters, and at the longest pauses between its lines. A narrator, or the
 * music, leaves more room there than between two paragraphs. Nothing of it is stored, as it takes some milliseconds.
 */
import { hasNoChapters } from '../library/foundChapters';
import { needsReading, type IndexEntry } from '../library/index';
import type { Transcript } from './record';

/** Shorter ones stand between paragraphs too. */
const LEAST_PAUSE_MS = 1_500;
/** As many times as long as this book's usual pause. */
const TIMES_USUAL = 2.5;
/** Anything below is no pause, only the end of a word. */
const A_PAUSE_MS = 200;
/** Scenes are longer than this, and on average longer than that. */
const SHORTEST_MS = 90_000;
const USUAL_MS = 180_000;
/** A scene begins with a little of the silence before it. */
const MOST_SILENCE_MS = 300;

/** As time in the book, in order, its start among them. Empty: nobody can tell. */
export function scenesIn(t: Transcript, entry: IndexEntry): number[] {
  if (needsReading(entry) || !t.parts.some((p) => p.lines.length)) return [];
  const pauses: Array<{ at: number; ms: number }> = [];
  let heardMs = 0;
  let startMs = 0;
  for (const { fileId, durationMs } of entry.parts) {
    const part = t.parts.find((p) => p.fileId === fileId);
    part?.lines.forEach(([, endMs], i) => {
      const next = part.lines[i + 1];
      const ms = next ? next[0] - endMs : 0;
      if (ms >= A_PAUSE_MS && next![0] <= durationMs) pauses.push({ at: startMs + endMs + Math.min(ms / 2, MOST_SILENCE_MS), ms });
    });
    heardMs += Math.min(part?.toMs ?? 0, durationMs);
    startMs += durationMs;
  }
  pauses.sort((a, b) => b.ms - a.ms);
  const usual = pauses[pauses.length >> 1]?.ms ?? 0;
  const long = pauses.slice(0, Math.floor(heardMs / USUAL_MS)).filter((p) => p.ms >= Math.max(LEAST_PAUSE_MS, usual * TIMES_USUAL));
  const scenes = [0, ...(hasNoChapters(entry) ? [] : entry.chapters.map((c) => c.startMs).filter((ms) => ms > 0))];
  for (const { at } of long) if (scenes.every((s) => Math.abs(s - at) >= SHORTEST_MS)) scenes.push(Math.round(at));
  return scenes.sort((a, b) => a - b);
}
