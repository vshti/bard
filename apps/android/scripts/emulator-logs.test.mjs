import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BEGIN, END, packedIn } from './emulator-logs.mjs';

const T = '2026-12-27T01:51:28.0828574Z ';

test('takes the archive out of a log, also one with Windows line ends', () => {
  const text = Buffer.from('what the phone said '.repeat(20)).toString('base64');
  const lines = ['##[group]a step', `echo '${BEGIN}'`, BEGIN, text.slice(0, 100), text.slice(100), END, 'more'].map((line) => T + line);
  for (const end of ['\n', '\r\n']) assert.equal(packedIn(lines.join(end)).toString(), 'what the phone said '.repeat(20));
});
test('a log without one', () => {
  assert.equal(packedIn(`${T}echo '${BEGIN}'\n${T}${END}`), null);
});
