/** What linked devices say to each other: each text is one of these. An older Bard passes over what it doesn't know. */
import type { PhoneAsk, PhoneSpeech } from '../../platform/types';

export type Word =
  /** Nothing, but that it is there. Also the first one. `eInk`: no colours there, and a slow screen. `web`: the website, not an app. */
  | { t: 'here'; name: string; eInk: boolean; web?: boolean }
  | { t: 'said'; said: PhoneSpeech }
  | { t: 'ask'; n: number; what: PhoneAsk }
  /** The answer to `ask`. `said`: how it stands after it. */
  | { t: 'done'; n: number; ok: boolean; said?: PhoneSpeech }
  /** A word that was held on an e-ink screen, to be seen here in colour. `language`: of its book. */
  | { t: 'word'; word: string; language: string }
  /** Which of its keys a device could give to another (`app/keyShare.ts`). */
  | { t: 'has'; keys: string[] }
  /** It wants some of them. The listener is asked there. */
  | { t: 'keysAsk'; n: number; keys: string[] }
  /** The answer. Null: no. */
  | { t: 'keys'; n: number; keys: Record<string, string> | null }
  /** What its clock says, for playing in step (`app/together.ts`), and the answer. */
  | { t: 'time'; n: number }
  | { t: 'timeIs'; n: number; at: number };

export type WordOf<T extends Word['t']> = Extract<Word, { t: T }>;

/** Null for what isn't one. Who reads a field looks at it again: another version may have sent it. */
export function wordIn(text: string): Word | null {
  try {
    const raw = JSON.parse(text) as { t?: unknown } | null;
    return typeof raw === 'object' && raw !== null && typeof raw.t === 'string' ? (raw as Word) : null;
  } catch {
    return null;
  }
}
