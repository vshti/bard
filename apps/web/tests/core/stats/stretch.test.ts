import { expect, test } from 'vitest';
import { joinLogs, logText, parseLog, withStretch, type Stretch } from '../../../src/core/stats/stretch';

const row = (change: Partial<Stretch> = {}): Stretch => ({ book: 'b', way: 'L', from: 0, to: 60, at: 1000, secs: 60, speed: 1, ...change });

test('what goes on after a short pause is one row', () => {
  const next = row({ from: 60, to: 120, at: 1090 });
  expect(withStretch([row()], next, 'a')).toEqual([row({ to: 120, secs: 120 })]);
  expect(withStretch([row()], { ...next, from: 50 }, 'a')).toHaveLength(1); // Play goes back a little
  expect(withStretch([row()], { ...next, at: 1500 }, 'a')).toHaveLength(2);
  expect(withStretch([row()], { ...next, from: 200, to: 260 }, 'a')).toHaveLength(2);
  expect(withStretch([row()], { ...next, book: 'c' }, 'a')).toHaveLength(2);
  expect(withStretch([row()], { ...next, way: 'R', speed: 0 }, 'a')).toHaveLength(2);
  expect(withStretch([row()], { ...next, speed: 1.5 }, 'a')).toHaveLength(2);
});

test('two versions of a file: the row that has grown stays, and none is lost', () => {
  const books = { b: { kind: 'a' as const, length: 5000, title: 'B' } };
  const [a, b] = [{ books, rows: [row(), row({ at: 5000 })] }, { books, rows: [row({ to: 120, secs: 120 }), row({ at: 3000 })] }];
  expect(joinLogs(a, b).rows).toEqual([row({ to: 120, secs: 120 }), row({ at: 3000 }), row({ at: 5000 })]);
  expect(joinLogs(b, a)).toEqual(joinLogs(a, b));
});

test('a file is read as it was written, and what makes no sense is left out', () => {
  const log = { books: { b: { kind: 't' as const, length: 9, title: 'B “x”' } }, rows: [row(), row({ way: 'R', at: 2000, speed: 0 })] };
  expect(parseLog(logText(log))).toEqual(log);
  expect(parseLog('{"v":2}')).toBe('newer');
  expect(parseLog('nonsense')).toBeNull();
  expect(parseLog('null')).toBeNull();
  const odd = parseLog('{"v":1,"books":[["b","a",10,"B"],["c"]],"rows":[[0,"L",0,5,1,5,1],[1,"L",0,5,1,5,1],[0,"X",0,5,1,5,1],[0,"L",9,5,1,5,1],null]}');
  expect(odd).toEqual({ books: { b: { kind: 'a', length: 10, title: 'B' } }, rows: [row({ to: 5, at: 1, secs: 5 })] });
});
