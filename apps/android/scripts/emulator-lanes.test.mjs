import assert from 'node:assert/strict';
import { test } from 'node:test';
import { carried, inOrder, optionsOf, Shared } from './emulator-lanes.mjs';

const GB = 1024 ** 3;
const CHECKS = {
  lock: { waits: 10 }, short: {}, later: { waits: 15 }, forget: { removes: 'a book' }, other: {}, sleep: { waits: 15 },
};

test('one emulator does the checks as they are listed, and what takes a book away last', () => {
  assert.deepEqual(inOrder(Object.keys(CHECKS), CHECKS, 1), ['lock', 'short', 'later', 'other', 'sleep', 'forget']);
});

test('several begin with the longest waits', () => {
  assert.deepEqual(inOrder(Object.keys(CHECKS), CHECKS, 2), ['later', 'sleep', 'lock', 'short', 'other', 'forget']);
  assert.deepEqual(inOrder(['forget', 'other', 'lock'], CHECKS, 2), ['lock', 'other', 'forget']);
});

test('the options: names, --install, --quick and --emulators', () => {
  assert.deepEqual(optionsOf([], CHECKS), { names: Object.keys(CHECKS), leftOut: [], emulators: 1, installs: false, films: false });
  assert.deepEqual(optionsOf(['--emulators', '2', 'short', '--install', '--film'], CHECKS), { names: ['short'], leftOut: [], emulators: 2, installs: true, films: true });
  assert.equal(optionsOf(['--emulators=3'], CHECKS).emulators, 3);
  const quick = optionsOf(['--quick'], CHECKS);
  assert.deepEqual([quick.names, quick.leftOut], [['short', 'forget', 'other'], ['lock', 'later', 'sleep']]);
});

test('a strange option, number or name is refused', () => {
  for (const args of [['--fast'], ['nothing'], ['toString'], ['--emulators'], ['--emulators', '0'], ['--emulators', '1.5'], ['--emulators', 'short'], ['--emulators=']]) {
    assert.throws(() => optionsOf(args, CHECKS), /emulator-check\.mjs: /, args.join(' '));
  }
  assert.throws(() => optionsOf(['--quick', 'lock'], CHECKS), /nothing is left/);
});

test('no more emulators than the PC has cores for', () => {
  const pc = { cores: 16, freeBytes: 64 * GB };
  assert.deepEqual(carried({ ...pc, emulators: 4, starts: 4 }), { emulators: 4, warning: null });
  assert.throws(() => carried({ ...pc, emulators: 5, starts: 5 }), /at most 4 .*cores/);
});

test('with tight memory they run, and it says so', () => {
  const pc = { cores: 16, emulators: 2, starts: 2 };
  assert.deepEqual(carried({ ...pc, freeBytes: 14 * GB }), { emulators: 2, warning: null });
  const tight = carried({ ...pc, freeBytes: 12.3 * GB }); // so much was free when all checks passed on two
  assert.equal(tight.emulators, 2);
  assert.match(tight.warning, /tight.* 12\.3 GB .* 13\.8 GB/);
  assert.equal(carried({ ...pc, starts: 1, freeBytes: 8 * GB }).warning, null); // the other one runs already
});

test('with too little memory it is as many as fit, and one at least', () => {
  const pc = { cores: 16 };
  const two = carried({ ...pc, emulators: 3, starts: 3, freeBytes: 13 * GB });
  assert.equal(two.emulators, 2);
  assert.match(two.warning, /3 emulators.*2/);
  assert.equal(carried({ ...pc, emulators: 2, starts: 2, freeBytes: 11 * GB }).emulators, 1);
  assert.equal(carried({ ...pc, emulators: 2, starts: 1, freeBytes: 3 * GB }).emulators, 1); // the one that runs already
  assert.equal(carried({ ...pc, emulators: 2, starts: 2, freeBytes: 1 * GB }).emulators, 1);
  assert.deepEqual(carried({ cores: 2, emulators: 1, starts: 1, freeBytes: 1 * GB }), { emulators: 1, warning: null }); // as before
});

test('each check is given once, to whoever asks', () => {
  const shared = new Shared(['a', 'b', 'c']);
  assert.deepEqual([shared.next(1), shared.next(2), shared.next(1), shared.next(2)], ['a', 'b', 'c', null]);
});

test('what an emulator had in hand when it ended was not run, and the others go on with the rest', () => {
  const shared = new Shared(['a', 'b', 'c']);
  shared.next(1);
  shared.next(2);
  assert.deepEqual(shared.ended(1), ['a']);
  assert.equal(shared.next(2), 'c');
  shared.done(2);
  assert.deepEqual(shared.ended(2), []);
});

test('what nobody was left to do is told', () => {
  const shared = new Shared(['a', 'b', 'c']);
  shared.next(1);
  assert.deepEqual(shared.ended(1), ['a']);
  assert.deepEqual(shared.left(), ['b', 'c']);
  assert.deepEqual(shared.left(), []);
});
