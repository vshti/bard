/**
 * What `emulator-check.mjs` saw while a check ran, and what is wrong with it: where Bard stood at each look
 * at the phone, and every place that came to Drive. Times in a book count from the start of the book, over
 * all of its files.
 */
const SECOND = 1_000;
/** How far a place may be from what was heard. */
export const NEAR_MS = 2 * SECOND;
/** After more than a minute of pause, Play goes back this far. */
const BACK_MS = 2 * SECOND;
/** An iPad's place, long ago, is rewound more. */
const BACK_FROM_CHOSEN_MS = 10 * SECOND;
/** One character of an ebook's text, on the time scale of places. */
const UNIT_MS = 60;
/** Looks that may fail in one check: an emulator that is changing its network can miss an answer. */
const MISSED = 3;

export const clock = (ms) => `${(ms / SECOND).toFixed(1)} s`;

/**
 * Where in the book a record is; null when it names a file the book doesn't have. An ebook's page counts as the start
 * of the sentence that is spoken there, or of the next one: `book.texts` has the chapters' files in order, and
 * `book.spoken` the sentences, `{ chapter, to, file, begin }`.
 */
export function bookMsOf(book, record) {
  const file = book.files.indexOf(record.partFileId);
  if (file >= 0) return bookMsAt(book, file, record.partOffsetMs);
  const chapter = book.texts?.indexOf(record.partFileId) ?? -1;
  if (chapter < 0) return null;
  const unit = record.partOffsetMs / UNIT_MS;
  const next = book.spoken.find((s) => s.chapter > chapter || (s.chapter === chapter && s.to > unit)) ?? book.spoken.at(-1);
  return bookMsAt(book, next.file, next.begin);
}
export const bookMsAt = (book, file, ms) => book.lengths.slice(0, file).reduce((sum, length) => sum + length, ms);

export class Watch {
  looks = [];
  places = [];
  missed = { looks: 0, drive: 0 };
  #books;
  #chosen = [];
  #expected = new Map();
  #gone = new Map();
  #back = BACK_MS;

  /** Books as `{ id, files, lengths }`. Each begins at 0. */
  constructor(books) {
    this.#books = new Map(books.map((book) => [book.id, book]));
  }
  begin(atMs) {
    this.look({ atMs, state: 'none' });
  }

  /** `{ atMs, state, plays, speed, bookId, ms, from }`: at `ms`, having played on since `from`. */
  look(look) {
    this.looks.push(look);
  }
  place(record) {
    this.places.push(record);
  }

  /** The book has no record in Drive any more. */
  gone(bookId) {
    this.#gone.set(bookId, this.places.length);
  }

  /** The listener, or a followed place, went to `ms`. From the last look on, or from `atMs`, that is no fault. */
  chose(bookId, ms, atMs = this.looks.at(-1).atMs) {
    this.#chosen.push({ bookId, ms, atMs });
  }
  /** The process was killed: what was not saved is heard again. */
  mayRepeat(ms) {
    this.#back = ms;
  }
  /** Where the book stopped for the last time; null for a forgotten one. */
  expects(bookId, ms) {
    this.#expected.set(bookId, ms);
  }

  /** What is wrong; nothing when it is empty. */
  wrong() {
    return [...this.#jumps(), ...this.#unheard(), ...this.#older(), ...this.#atTheEnd(), ...this.#missed()];
  }

  /** From one look at a book to the next, it moves by no more than there was sound. */
  *#jumps() {
    const last = new Map();
    for (const [i, look] of this.looks.entries()) {
      if (look.ms === undefined) continue;
      // What is not known of the time between: until the look after the last one, and since the one before this.
      const before = last.get(look.bookId) ?? { look: { ms: 0 }, until: 0 };
      const heard = before.look.plays ? (before.until - before.look.atMs) * before.look.speed : 0;
      const playedOn = before.look.plays && before.index === i - 1;
      // While it waits for more of the file, there was sound just before; Android gives no speed for that time.
      // For a moment after Play it tells the state from before; the next look finds the book playing.
      const next = this.looks[i + 1];
      const begins = look.state === 'BUFFERING' || (next?.plays && next.bookId === look.bookId);
      const since = (look.plays || begins) && !playedOn ? (look.atMs - this.looks[i - 1].atMs) * (look.speed || 1) : 0;
      // It goes back only to play, and never when it stops.
      const stops = playedOn && look.state === 'PAUSED';
      const from = before.look.ms - NEAR_MS - (stops ? 0 : this.#back);
      const to = before.look.ms + NEAR_MS + heard + since;
      if ((look.ms < from || look.ms > to) && !this.#isChosen(look, since)) yield `it jumps from ${clock(before.look.ms)} to ${clock(look.ms)}`;
      last.set(look.bookId, { look, index: i, until: this.looks[i + 1]?.atMs ?? look.atMs });
    }
  }
  /** `since`: how long there can have been sound before a wait for more of the file. */
  #isChosen(look, since) {
    return this.#chosen.some((c) =>
      c.bookId === look.bookId && c.atMs <= look.atMs && look.ms >= c.ms - BACK_FROM_CHOSEN_MS - NEAR_MS
      && look.ms <= c.ms + NEAR_MS + (look.plays ? (look.atMs - c.atMs) * look.speed : since));
  }

  /** The place the phone sent is where the book stood at the time it gives. */
  *#unheard() {
    for (const place of this.places) {
      const book = this.#books.get(place.bookId);
      if (!book) yield `Drive got a place of ${place.bookId}`;
      else if (bookMsOf(book, place) === null) yield `Drive got a place in a file that is not in ${book.id}`;
      // A new book is noted at its start as never listened to; it loses to every place that was.
      else if (Date.parse(place.listenedAt) === 0 && bookMsOf(book, place) === 0) continue;
      else if (place.deviceId !== 'ipad' && !this.#wasThere(book.id, bookMsOf(book, place), Date.parse(place.listenedAt))) {
        yield `Drive got ${clock(bookMsOf(book, place))}, which nobody heard at that time`;
      }
    }
  }
  #wasThere(bookId, ms, atMs) {
    const isNear = (other) => Math.abs(ms - other) <= NEAR_MS;
    if (this.#chosen.some((c) => c.bookId === bookId && atMs >= c.atMs && isNear(c.ms))) return true;
    const next = this.looks.findIndex((look) => look.atMs > atMs);
    const [before, after] = next < 0 ? [this.looks.at(-1)] : [this.looks[next - 1], this.looks[next]];
    const stood = (look) => look?.bookId === bookId && look.ms !== undefined;
    if (stood(before)) {
      // The sound may have ended between the two looks.
      const until = before.plays ? before.ms + (atMs - before.atMs) * before.speed : before.ms;
      const goesOn = stood(after) && after.plays && before.plays;
      if (goesOn ? isNear(until) : ms >= before.ms - NEAR_MS && ms <= until + NEAR_MS) return true;
    }
    if (!stood(after)) return false;
    if (after.plays) return isNear(Math.max(after.from, after.ms - (after.atMs - atMs) * after.speed));
    return !stood(before) && isNear(after.ms);
  }

  *#older() {
    const last = new Map();
    for (const place of this.places) {
      const before = last.get(place.bookId);
      if (before && Date.parse(place.listenedAt) < Date.parse(before.listenedAt)) {
        yield `the older place ${clock(place.partOffsetMs)} replaced the newer ${clock(before.partOffsetMs)}`;
      }
      last.set(place.bookId, place);
    }
  }

  *#atTheEnd() {
    for (const [bookId, ms] of this.#expected) {
      const place = this.places.slice(this.#gone.get(bookId) ?? 0).findLast((p) => p.bookId === bookId);
      const has = place ? bookMsOf(this.#books.get(bookId), place) : null;
      if (ms === null ? has !== null : has === null || Math.abs(has - ms) > SECOND) {
        yield `at the end Drive has ${has === null ? 'nothing' : clock(has)} of ${bookId}, not ${ms === null ? 'nothing' : clock(ms)}`;
      }
    }
  }

  *#missed() {
    if (this.missed.looks > MISSED) yield `${this.missed.looks} looks at the phone failed`;
    if (this.missed.drive > MISSED) yield `${this.missed.drive} looks at Drive failed`;
  }
}
