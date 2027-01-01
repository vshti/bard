/** A made-up book for the pairing tests: its sentences, the audiobook that says them, and what was heard in it. */
import type { Line } from '../../src/core/spoken/record';
import { makeEpub } from '../../src/dev/makeEpub';

const NOUNS = 'lamp harbour kettle ladder feather compass ledger winter window bell engine river orchard market candle letter tower bridge garden mirror'.split(' ');
const VERBS = 'counted carried painted followed dropped answered measured lifted folded opened buried mended'.split(' ');
/** The first 60 are all different. */
export const sentence = (n: number): string =>
  `The ${NOUNS[n % 20]} ${VERBS[(n * 7) % 12]} a ${NOUNS[(n * 3 + 5) % 20]} near the ${NOUNS[(n * 11 + 2) % 20]} while ${VERBS[(n * 5 + 1) % 12]} things waited ${n % 2 ? 'outside' : 'within'}.`;
export const range = (from: number, to: number): string[] => Array.from({ length: to - from }, (_, i) => sentence(from + i));
/** So long is each when it is spoken. */
export const MS = 4_000;
export const said = (texts: string[], at = 0): Line[] => texts.map((t, i) => [at + i * MS, at + i * MS + MS - 500, t.toLowerCase().replace(/[.,]/g, '')]);

/** Two chapters of twenty sentences, after a page that nobody reads aloud. */
export const pairEpub = (title = 'Tress'): Promise<Uint8Array> =>
  makeEpub({
    title,
    author: 'B. S.',
    chapters: [
      { path: 'rights.xhtml', title: 'Rights', body: '<p>All of this was made up for a test.</p>' },
      ...[0, 1].map((c) => ({ path: `c${c + 1}.xhtml`, title: `Chapter ${c + 1}`, body: [0, 1].map((p) => `<p>${range(c * 20 + p * 10, c * 20 + p * 10 + 10).join(' ')}</p>`).join('') })),
    ],
  });

export const transcriptOf = (bookId: string, parts: Array<{ fileId: string; size: number; lines: Line[] }>): string =>
  JSON.stringify({ schemaVersion: 1, bookId, updatedAt: '2026-12-01T00:00:00.000Z', parts: parts.map((p) => ({ ...p, toMs: p.lines.at(-1)?.[1] ?? 0, whole: true })) });
