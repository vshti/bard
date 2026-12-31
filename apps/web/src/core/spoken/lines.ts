/** Makes sentences of the words that were heard. They come piece by piece, and a sentence can go on in the next one. */
import type { Line } from './record';

/** In its file; how sure it was, in percent. */
export type Word = [ms: number, word: string, sure: number];

/** More than this, and it is one endless sentence to the eye. */
const MOST_WORDS = 45;
/** Whoever is silent for so long has ended the sentence, whatever stands behind it. */
const SILENCE_MS = 2_500;
/** A voice that reads needs about so long for a letter. */
const LETTER_MS = 75;
const LEAST_MS = 350;

const ENDS = /[.!?…]["'”’)\]]*$/;
const TITLES = /^["'“‘(]*(?:Mr|Mrs|Ms|Dr|St|Prof|Capt|Lt|Sgt|Col|Gen|Sr|Jr|Mt|vs|etc|No|\p{Lu})\.$/u;
const BEGINS = /^["'“‘(\[¿¡—-]*[\p{Lu}\p{Lt}\p{Lo}\p{N}]/u;

export class LineMaker {
  private open: Word[] = [];

  /** `toMs`: heard up to here. Returns the sentences that are over, and where the first one that isn't begins. */
  hear(words: Word[], toMs: number): { lines: Line[]; toMs: number } {
    const lines: Line[] = [];
    for (const word of words) {
      const last = this.open.at(-1);
      if (last && this.isOver(last, word)) lines.push(this.close(word[0]));
      this.open.push(word);
    }
    // Nothing more came for a while.
    const last = this.open.at(-1);
    if (last && toMs - last[0] > SILENCE_MS + saying(last[1])) lines.push(this.close(toMs));
    return { lines, toMs: this.open[0]?.[0] ?? toMs };
  }

  /** The file is over. */
  end(toMs: number): Line[] {
    return this.open.length ? [this.close(toMs)] : [];
  }

  private isOver(last: Word, next: Word): boolean {
    if (next[0] - last[0] > SILENCE_MS + saying(last[1])) return true;
    if (this.open.length >= MOST_WORDS) return /[,;:—-]$/.test(last[1]) || this.open.length >= MOST_WORDS * 1.5;
    return ENDS.test(last[1]) && !TITLES.test(last[1]) && BEGINS.test(next[1]);
  }

  private close(nextMs: number): Line {
    const words = this.open;
    this.open = [];
    const [lastMs, last] = words.at(-1)!;
    const text = words.map((w) => w[1]).join(' ').replace(/\s+/g, ' ').trim();
    return [words[0]![0], Math.max(lastMs + 1, Math.min(nextMs, lastMs + saying(last) * 2)), text];
  }
}

const saying = (word: string): number => Math.max(LEAST_MS, word.length * LETTER_MS);
