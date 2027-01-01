/** The text beside the cover, as the wheel of an alarm clock: what is said, in rows as wide as the wheel. */
/** Further than this, the wheel doesn't turn to a sentence: it starts anew there. */
const FAR = 40;

/** The book, one sentence after another. */
export interface WheelText {
  has(index: number): boolean;
  /** Null: they are on their way. */
  words(index: number): string | null;
}

export interface Row {
  /** Where on the wheel. It may be below 0: the wheel starts at the sentence that was first looked at. */
  at: number;
  /** Of its sentence. */
  index: number;
  text: string;
  /** How much of the sentence comes before it: 0 to 1. */
  from: number;
}

/** Breaks where a space is. A word that is wider than the wheel has a row of its own. */
export function breakRows(text: string, fits: (row: string) => boolean): string[] {
  const rows: string[] = [];
  let row = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const longer = row ? `${row} ${word}` : word;
    if (row && !fits(longer)) {
      rows.push(row);
      row = word;
    } else row = longer;
  }
  if (row) rows.push(row);
  return rows;
}

/** Breaks sentences into rows only as they are looked at: a book has thousands. */
export class WheelRows {
  private rows = new Map<number, Row>();
  private firstRow = new Map<number, number>();
  /** Sentences [low, high) lie on rows [top, bottom). */
  private low = 0;
  private high = 0;
  private top = 0;
  private bottom = 0;

  constructor(
    private readonly text: WheelText,
    private readonly fits: (row: string) => boolean,
  ) {}

  /** Null: the book has nothing there, or not yet. */
  row(at: number): Row | null {
    while (at < this.top && this.before());
    while (at >= this.bottom && this.after());
    return this.rows.get(at) ?? null;
  }

  /** The row that is being read. `fresh`: it is too far to turn there. Null while its words are on their way. */
  find(index: number, part: number): { at: number; fresh: boolean } | null {
    const fresh = this.low === this.high || index < this.low - FAR || index >= this.high + FAR;
    if (fresh) {
      this.rows.clear();
      this.firstRow.clear();
      this.low = this.high = index;
      this.top = this.bottom = 0;
    }
    while (index < this.low && this.before());
    while (index >= this.high && this.after());
    let at = this.firstRow.get(index);
    if (at === undefined) return null;
    for (let next = this.rows.get(at + 1); next?.index === index && next.from <= part; next = this.rows.get(at + 1)) at++;
    return { at, fresh };
  }

  private broken(index: number): string[] | null {
    const words = this.text.has(index) ? this.text.words(index) : null;
    if (words === null) return null;
    const rows = breakRows(words, this.fits);
    return rows.length ? rows : [''];
  }
  private put(index: number, first: number, rows: string[]): void {
    const all = Math.max(1, rows.reduce((sum, r) => sum + r.length + 1, 0));
    let before = 0;
    this.firstRow.set(index, first);
    rows.forEach((text, i) => {
      this.rows.set(first + i, { at: first + i, index, text, from: before / all });
      before += text.length + 1;
    });
  }
  /** False: there is nothing more, or not yet. */
  private before(): boolean {
    const rows = this.broken(this.low - 1);
    if (!rows) return false;
    this.top -= rows.length;
    this.put(--this.low, this.top, rows);
    return true;
  }
  private after(): boolean {
    const rows = this.broken(this.high);
    if (!rows) return false;
    this.put(this.high++, this.bottom, rows);
    this.bottom += rows.length;
    return true;
  }
}
