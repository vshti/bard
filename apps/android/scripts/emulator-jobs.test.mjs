import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jobsOf } from './emulator-jobs.mjs';

const ALL = ['lock', 'sleep', 'play-later', 'back', 'turn', 'a-new-one', 'forget'];
const names = (jobs) => jobs.flatMap((job) => job.split(' ')).sort();

test('every check runs once, one that is new too', () => {
  assert.deepEqual(names(jobsOf(ALL)), [...ALL].sort());
});
test('the long waits are on machines of their own', () => {
  const jobs = jobsOf(ALL);
  for (const long of ['lock', 'sleep', 'play-later']) assert.equal(jobs.filter((job) => job.split(' ').includes(long)).length, 1);
  assert.ok(!jobs.some((job) => job.includes('sleep') && job.includes('play-later')));
});
test('only the checks that are asked for, each once', () => {
  assert.deepEqual(jobsOf(ALL, ['turn', 'back', 'turn']), ['turn back']);
});
test('quick leaves the long waits out', () => {
  assert.deepEqual(names(jobsOf(ALL, ['quick'])), ['a-new-one', 'back', 'forget', 'turn']);
  assert.throws(() => jobsOf(ALL, ['quick', 'lock']), /no check to run/);
});
test('a wrong name is refused, and the right ones are told', () => {
  assert.throws(() => jobsOf(ALL, ['bakc']), /no check called bakc.*back/);
  assert.throws(() => jobsOf(ALL, ['constructor']), /no check called/);
});
