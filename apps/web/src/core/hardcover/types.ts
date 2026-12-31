/** Plan 5: what Bard knows of a book on hardcover.app. */

/** Hardcover's own numbers. */
export const WANT = 1 as const;
export const READING = 2 as const;
export const READ = 3 as const;
export const PAUSED = 4 as const;
export const STOPPED = 5 as const;
export type Status = 1 | 2 | 3 | 4 | 5;
export const isStatus = (v: unknown): v is Status => typeof v === 'number' && Number.isInteger(v) && v >= WANT && v <= STOPPED;

export type Format = 'physical' | 'audio' | 'ebook';

export interface FoundBook {
  id: number;
  title: string;
  author?: string;
  year?: number;
  slug?: string;
  imageUrl?: string;
  hasAudio?: boolean;
  hasEbook?: boolean;
}

export interface Edition {
  id: number;
  format: Format | null;
  title?: string;
  /** Of an audiobook. */
  seconds?: number;
  pages?: number;
  year?: number;
  publisher?: string;
  language?: string;
  imageUrl?: string;
}

/** Days are `YYYY-MM-DD`, as the reader's calendar has them. */
export interface Shelf {
  status: Status;
  startedOn?: string;
  finishedOn?: string;
  /** These days are Bard's guess: Hardcover's own win over them. */
  guessed?: Array<'startedOn' | 'finishedOn'>;
  /** 0.5 to 5 stars, by halves. */
  rating?: number;
}

/** The Hardcover book, and the version of it that is read. Null: any. */
export interface Match {
  id: number;
  title: string;
  author?: string;
  slug?: string;
  imageUrl?: string;
  edition: Edition | null;
}
