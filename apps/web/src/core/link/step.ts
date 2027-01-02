/** Two players in step: whose clock is how far off, how far apart they are, and what brings them together. */
import type { PhoneSpeech } from '../../platform/types';

/** How far another device's clock is before this one's. The quickest answer tells it best: it waited least on its way. */
export function createClock(): { heard(askedAt: number, now: number, theirs: number): void; aheadMs(): number | null } {
  const KEPT = 12;
  let samples: Array<{ tookMs: number; aheadMs: number }> = [];
  return {
    heard(askedAt, now, theirs) {
      const tookMs = Math.max(0, now - askedAt);
      samples = [...samples, { tookMs, aheadMs: theirs + tookMs / 2 - now }].slice(-KEPT);
    },
    aheadMs: () => samples.reduce<{ tookMs: number; aheadMs: number } | null>((best, s) => (best && best.tookMs <= s.tookMs ? best : s), null)?.aheadMs ?? null,
  };
}

type Parts = ReadonlyArray<{ fileId: string; durationMs: number }>;

/** Where in the book a voice is at `at`, by the clock that its `at` is of. Null for another sound than the book has. */
export function bookMsAtTime(said: PhoneSpeech, at: number, parts: Parts): number | null {
  let before = 0;
  for (const part of parts) {
    if (part.fileId === said.file) return before + (said.ms ?? 0) + (said.sounds ? (at - (said.at ?? at)) * (said.rate ?? 1) : 0);
    before += part.durationMs;
  }
  return null;
}

export function spotAt(bookMs: number, parts: Parts): { file: string; ms: number } | null {
  let left = Math.max(0, bookMs);
  for (const part of parts) {
    if (left < part.durationMs) return { file: part.fileId, ms: Math.round(left) };
    left -= part.durationMs;
  }
  return null;
}

/** Nearer than this it is left alone. */
const APART_MS = 35;
/** It is made good in about so long, and never so fast that one hears it. */
const WITHIN_MS = 5_000;
const MOST = 0.05;

/** How much faster than the book it plays, and for how long, to get `apartMs` further. Null: they are together. */
export function catchUp(apartMs: number): { pace: number; forMs: number } | null {
  if (Math.abs(apartMs) < APART_MS) return null;
  const by = Math.round(Math.min(MOST, Math.max(-MOST, apartMs / WITHIN_MS)) * 200) / 200 || Math.sign(apartMs) / 200;
  return { pace: 1 + by, forMs: apartMs / by };
}

export const middleOf = (values: readonly number[]): number => [...values].sort((a, b) => a - b)[values.length >> 1] ?? 0;
