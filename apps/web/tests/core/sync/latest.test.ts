/**
 * Picking the newest listening (plan 1.5 Task 1). The cases live in
 * `latest-position.json` because Plan 3's Kotlin code runs the same file.
 * `latest` and `previous` there are device ids (`previous` may be null);
 * `latestPositionMs` and `previousPositionMs` say which position when that
 * device has more than one. `book` is what the device knows of the files, for
 * places in two of them (plan 1.6.1); without it only one file can match.
 */
import { expect, test } from 'vitest';
import cases from '../../fixtures/latest-position.json';
import { pickLatest } from '../../../src/core/sync/latest';
import type { BookParts } from '../../../src/core/sync/place';
import type { PendingOpenResult } from '../../../src/core/sync/records';

interface Case {
  name: string;
  deviceId: string;
  result: PendingOpenResult;
  book?: BookParts;
  latest: string;
  previous: string | null;
  latestPositionMs?: number;
  previousPositionMs?: number;
}

/** The position the case's input gives a device, to compare whole entries. */
function positionOf(result: PendingOpenResult, deviceId: string): number | undefined {
  const all = result.kind === 'conflict' ? result.entries : [result.local, result.remote];
  return all.find((e) => e?.deviceId === deviceId)?.bookPositionMs;
}

test.each(cases as unknown as Case[])('$name', (c) => {
  const { deviceId, result, latest, previous, latestPositionMs, previousPositionMs } = c;
  const before = structuredClone(result);
  const picked = pickLatest(result, deviceId, c.book);
  expect(picked.latest.deviceId).toBe(latest);
  expect(picked.latest.bookPositionMs).toBe(latestPositionMs ?? positionOf(result, latest));
  expect(picked.previous?.deviceId ?? null).toBe(previous);
  if (previous) expect(picked.previous?.bookPositionMs).toBe(previousPositionMs ?? positionOf(result, previous));
  expect(result).toEqual(before); // pure: the input is untouched
});
