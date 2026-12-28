import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bookMsOf, Watch } from './emulator-watch.mjs';

const ONE = { id: 'one', files: ['one-a'], lengths: [1_440_000] };
const TWO = { id: 'two', files: ['two-a', 'two-b'], lengths: [60_000, 180_000] };
const T0 = Date.parse('2026-12-25T00:00:00.000Z');

/** A run told as looks and places; times are seconds since its start. */
class Run {
  watch = new Watch([ONE, TWO]);
  constructor() {
    this.watch.begin(T0);
  }
  /** Sound from `from` to `to`, a look every `every` seconds; the book stands at `at` when it begins. */
  plays(from, to, at, { book = ONE, every = 2, speed = 1 } = {}) {
    for (let s = from; s <= to; s += every) this.look(s, at + (s - from) * speed, { book, speed, since: at });
    return this;
  }
  look(s, at, { book = ONE, speed = 1, state = 'PLAYING', since = at } = {}) {
    this.watch.look({ atMs: T0 + s * 1000, state, plays: state === 'PLAYING', speed, bookId: book.id, ms: at * 1000, from: since * 1000 });
    return this;
  }
  paused(s, at, more) {
    return this.look(s, at, { ...more, state: 'PAUSED' });
  }
  nothing(s) {
    this.watch.look({ atMs: T0 + s * 1000, state: 'none' });
    return this;
  }
  /** Drive gets the place `at` seconds into file `file`, last heard at `s`. */
  drive(s, at, { book = ONE, file = 0, deviceId = 'phone' } = {}) {
    const listenedAt = new Date(T0 + s * 1000).toISOString();
    this.watch.place({ bookId: book.id, partFileId: book.files[file] ?? 'another', partOffsetMs: at * 1000, listenedAt, deviceId });
    return this;
  }
  expects(at, book = ONE) {
    this.watch.expects(book.id, at === null ? null : at * 1000);
    return this;
  }
  right() {
    assert.deepEqual(this.watch.wrong(), []);
  }
  wrong(pattern) {
    assert.match(this.watch.wrong().join('; '), pattern);
  }
}

// ---- planted faults: each of them is a place that is lost, or that nobody reached

test('a pause that jumps to the beginning', () => {
  new Run().plays(0, 40, 0).paused(42, 0).drive(41, 0).expects(0).wrong(/jumps from 40\.0 s to 0\.0 s.*Drive got 0\.0 s/);
});
test('a pause that jumps ahead', () => {
  new Run().plays(0, 40, 0).paused(42, 500).drive(41, 500).expects(500).wrong(/jumps from 40\.0 s to 500\.0 s.*Drive got 500\.0 s/);
});
test('a pause a little further than there was time for', () => {
  new Run().plays(0, 40, 0).paused(42, 46).drive(41, 46).expects(46).wrong(/jumps from 40\.0 s/);
});
test('a place heard long ago, written as if it were heard now', () => {
  new Run().plays(0, 40, 0).paused(42, 41).drive(41, 41).drive(41.5, 12).wrong(/Drive got 12\.0 s/);
});
test('another place in Drive at the end than where it stopped', () => {
  new Run().plays(0, 40, 0).paused(42, 41).drive(41, 41).drive(41.1, 38).expects(41).wrong(/at the end Drive has 38\.0 s of one, not 41\.0 s/);
});
test('no place in Drive at the end', () => {
  new Run().plays(0, 40, 0).paused(42, 41).expects(41).wrong(/at the end Drive has nothing of one/);
});
test('a forgotten place that is back', () => {
  new Run().plays(0, 40, 0).paused(42, 41).drive(41, 41).expects(null).wrong(/at the end Drive has 41\.0 s of one, not nothing/);
});
test('a forgotten place that came back after it was gone', () => {
  const run = new Run().plays(0, 40, 0).paused(42, 41).drive(41, 41).expects(null);
  run.watch.gone('one');
  run.right();
  run.drive(41, 41).wrong(/at the end Drive has 41\.0 s of one, not nothing/);
});
test('Play that starts at the beginning again', () => {
  new Run().plays(0, 40, 0).paused(42, 41).plays(44, 60, 0).drive(60, 16).expects(16).wrong(/jumps from 41\.0 s to 0\.0 s/);
});
test('a jump ahead while it plays', () => {
  new Run().plays(0, 20, 0).plays(22, 40, 60).drive(40, 78).expects(78).wrong(/jumps from 20\.0 s to 60\.0 s/);
});
test('a start that is not at the beginning of a new book', () => {
  new Run().plays(4, 20, 300).drive(20, 316).expects(316).wrong(/jumps from 0\.0 s to 300\.0 s/);
});
test('the right time in the wrong file', () => {
  new Run().plays(0, 70, 0, { book: TWO }).paused(72, 71, { book: TWO }).drive(71, 11, { book: TWO, file: 0 }).expects(71, TWO).wrong(/Drive got 11\.0 s/);
});
test('a file that is not of the book', () => {
  new Run().plays(0, 40, 0).drive(40, 40, { file: 7 }).wrong(/a file that is not in one/);
});
test('an older place over a newer one', () => {
  new Run().plays(0, 40, 0).drive(30, 30).drive(20, 20).wrong(/the older place 20\.0 s replaced the newer 30\.0 s/);
});
test('many looks that failed', () => {
  const run = new Run().plays(0, 40, 0).drive(40, 40);
  run.watch.missed.looks = 4;
  run.wrong(/4 looks at the phone failed/);
  run.watch.missed = { looks: 0, drive: 4 };
  run.wrong(/4 looks at Drive failed/);
});

test('further on than there was time for, waiting for more of the file', () => {
  new Run().nothing(2).look(4, 6, { state: 'BUFFERING', speed: 0 }).plays(6, 20, 6).drive(20, 20).expects(20).wrong(/jumps from 0\.0 s to 6\.0 s/);
});

// ---- what is right, and must not be reported

test('a first sound between two looks, and then a wait for more of the file', () => {
  new Run().nothing(2).look(4.2, 2.1, { state: 'BUFFERING', speed: 0 }).plays(8, 20, 4.5).drive(20, 16.5).expects(16.5).right();
});
test('ten minutes with a look every ten seconds', () => {
  new Run().plays(0, 600, 0, { every: 10 }).paused(608, 606).drive(123, 123).drive(244.5, 244.5).drive(606, 606).expects(606).right();
});
test('a pause between two looks, and Play two seconds before it', () => {
  new Run().plays(0, 40, 0).paused(42, 40.5).drive(40.5, 40.5).paused(1000, 40.5).plays(1002, 1010, 40).drive(1010, 48).expects(48).right();
});
test('a call: silent, then on', () => {
  new Run().plays(0, 10, 0).paused(12, 11.7).drive(11.7, 11.7).paused(20, 11.7).plays(22, 30, 12.5).drive(21, 11.8).drive(30, 20.5).expects(20.5).right();
});
test('killed: up to fifteen seconds are heard again, when the check says so', () => {
  const run = () => new Run().plays(0, 40, 0).nothing(42).nothing(44);
  const after = (r) => r.look(45, 32, { state: 'BUFFERING' }).plays(46, 54, 32).drive(54, 40).expects(40);
  after(run()).wrong(/jumps from 40\.0 s to 32\.0 s/);
  const killed = run();
  killed.watch.mayRepeat(17_000);
  after(killed).right();
});
test('a chosen place, a first sound from there, and then a wait for more of the file', () => {
  const then = (at) => {
    const run = new Run().plays(0, 4, 0).paused(6, 5.3);
    run.watch.chose('one', 50_000);
    return run.paused(30, 5.3).look(32.2, at, { state: 'BUFFERING', speed: 0 }).plays(34, 44, at + 1.8).drive(44, at + 11.8).expects(at + 11.8);
  };
  then(52.022).right();
  then(55).wrong(/jumps from 5\.3 s to 55\.0 s/);
});
test('the same waits, while Android still tells the state from before Play', () => {
  const first = (state) => new Run().nothing(2).look(5.8, 2.042, { state, speed: 0 });
  first('NONE').plays(9.8, 20, 6).drive(20, 16.2).expects(16.2).right();
  first('NONE').look(8, 2.042, { state: 'PAUSED', speed: 0 }).drive(8, 2.042).expects(2.042).wrong(/jumps from 0\.0 s to 2\.0 s/);
  const then = (at) => {
    const run = new Run().plays(0, 4, 0).paused(6, 5.3);
    run.watch.chose('one', 144_000);
    return run.paused(42, 5.3).paused(44.3, at).plays(46.3, 56.3, at + 1.9).drive(56.3, at + 11.9).expects(at + 11.9);
  };
  then(146.011).right();
  then(149).wrong(/jumps from 5\.3 s to 149\.0 s/);
});
test("the iPad's place, and Undo", () => {
  const run = new Run().plays(0, 32, 0).paused(34, 32.9).drive(32.9, 32.9);
  run.watch.chose('one', 300_000);
  run.drive(40, 300, { deviceId: 'ipad' }).plays(94, 104, 300).drive(104, 310);
  run.watch.chose('one', 32_900);
  run.drive(105, 32.9).plays(106, 112, 33).drive(112, 39).expects(39).right();
});
test('one and a half times the speed', () => {
  new Run().plays(0, 120, 0, { speed: 1.5 }).paused(122, 181).drive(60, 90).drive(120.6, 181).expects(181).right();
});
test('one and a half times the speed, sent as if it were once', () => {
  new Run().plays(0, 120, 0, { speed: 1.5 }).drive(60, 60).wrong(/Drive got 60\.0 s/);
});
test('on into the next file', () => {
  new Run().plays(0, 74, 0, { book: TWO }).paused(76, 75, { book: TWO }).drive(60.5, 0.5, { book: TWO, file: 1 }).drive(75, 15, { book: TWO, file: 1 }).expects(75, TWO).right();
});
test('another book meanwhile', () => {
  new Run().plays(0, 12, 0).paused(13, 12.5).drive(12.5, 12.5).expects(12.5).plays(16, 30, 0, { book: TWO }).drive(30, 14, { book: TWO }).expects(14, TWO).right();
});

test('a page of an ebook counts as the sentence that is spoken there, or as the next one', () => {
  const book = {
    id: 'e', files: ['e!a.mp3', 'e!b.mp3'], lengths: [10_000, 5_000], texts: ['e!map.xhtml', 'e!1.xhtml', 'e!2.xhtml', 'e!end.xhtml'],
    spoken: [{ chapter: 1, to: 50, file: 0, begin: 0 }, { chapter: 1, to: 90, file: 0, begin: 6_000 }, { chapter: 2, to: 40, file: 1, begin: 1_000 }],
  };
  const at = (partFileId, unit) => bookMsOf(book, { partFileId, partOffsetMs: unit * 60 });
  assert.deepEqual([at('e!map.xhtml', 3), at('e!1.xhtml', 49), at('e!1.xhtml', 50), at('e!1.xhtml', 95), at('e!end.xhtml', 0), at('x!1.xhtml', 0)], [0, 0, 6_000, 11_000, 11_000, null]);
  assert.equal(bookMsOf(book, { partFileId: 'e!b.mp3', partOffsetMs: 2_000 }), 12_000);
});

// A new book is noted at its start as never listened to (1970).
const NEVER = -T0 / 1000;
test('the note of a new book, before its first place', () => {
  new Run().plays(0, 40, 0).drive(NEVER, 0).paused(42, 41).drive(41, 41).expects(41).right();
});
test('that note anywhere but at the start, or over a real place', () => {
  new Run().plays(0, 40, 0).drive(NEVER, 12).wrong(/Drive got 12\.0 s/);
  new Run().plays(0, 40, 0).paused(42, 41).drive(41, 41).drive(NEVER, 0).wrong(/older place 0\.0 s replaced the newer 41\.0 s/);
});
