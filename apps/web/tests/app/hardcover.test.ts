/** Plan 5: matching a book, its status and progress, and the question whether Hardcover should hear of it. */
import { get, writable } from 'svelte/store';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createHardcover, type Hardcover } from '../../src/app/hardcover';
import { SESSION_KEY } from '../../src/core/hardcover/signIn';
import { PAUSED, READ, READING, STOPPED, WANT, type Match } from '../../src/core/hardcover/types';
import type { ProgressRecord } from '../../src/core/sync/records';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import { FakeHardcover } from '../../src/dev/fakeHardcover';
import { Kv } from '../fakes/kv';

const HOUR = 3_600_000;
const match: Match = { id: 101, title: 'The Lantern Road', edition: { id: 1012, format: 'audio', seconds: 36_000 } };

let site: FakeHardcover;
let local: Kv;
let hc: Hardcover;
const records = writable<Record<string, ProgressRecord>>({});
const library = writable<{ books: Record<string, unknown> }>({ books: { b: {}, c: {} } });
const marked = vi.fn();
let hasDrive = true;
let driveFails = false;
const remote: AppDataStore = {
  get: async () => null,
  put: async () => ({ version: '1' }),
  del: async () => {},
  list: async () => {
    if (driveFails) throw new Error('Drive is away');
    return [];
  },
};

const make = (): Hardcover =>
  createHardcover({
    clientId: 'bard',
    fetchFn: site.fetch,
    local,
    remote,
    now: () => new Date(),
    deviceId: 'here',
    hasDrive: () => hasDrive,
    records,
    library,
    reached: (r) => ({ fraction: r.bookPositionMs / (10 * HOUR), seconds: r.bookPositionMs / 1000 }),
    markFinished: async (bookId, finished) => {
      marked(bookId, finished);
      move(get(records)[bookId]?.bookPositionMs ?? 0, { finished }, bookId);
    },
  });

function move(ms: number, more: Partial<ProgressRecord> = {}, bookId = 'b'): void {
  const old = get(records)[bookId];
  const record = { schemaVersion: 1, bookId, partFileId: 'f', partOffsetMs: ms, bookPositionMs: ms, speed: 1, finished: old?.finished ?? false, updatedAt: new Date().toISOString(), deviceId: 'here', deviceName: 'Here', ...more } as ProgressRecord;
  records.update((r) => ({ ...r, [bookId]: record }));
  hc.moved(record);
}
const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);
const state = (bookId = 'b') => hc.stateOf(get(hc.links)[bookId], get(records)[bookId]);
const asked = (name: string): number => site.asked.filter((a) => a === name).length;
const seconds = (): number | null | undefined => site.entries[0]?.user_book_reads.at(-1)?.progress_seconds;

beforeEach(async () => {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 30, 12) });
  site = new FakeHardcover();
  local = new Kv();
  records.set({});
  hasDrive = true;
  driveFails = false;
  marked.mockClear();
  site.grant();
  await local.set(SESSION_KEY, { accessToken: site.access, refreshToken: site.refresh, expiresAt: Date.now() + 9e8 });
  await local.set('bard-hardcover-account', { id: 7, name: 'demo_reader' });
  hc = make();
  await hc.load();
});
afterEach(() => {
  hc.stop();
  vi.useRealTimers();
});

describe('the sign-in', () => {
  test('connects, remembers who it is, and disconnects', async () => {
    await hc.disconnect();
    expect(get(hc.account)).toBeNull();
    expect(asked('revoke')).toBe(1);
    const done = hc.connect();
    await wait(6000);
    await done;
    expect(get(hc.account)?.name).toBe('demo_reader');
    const again = make();
    await again.load();
    expect(get(again.account)?.name).toBe('demo_reader');
  });

  test('goes on in the next page, when Hardcover opened in place of this one', async () => {
    await hc.disconnect();
    site.pending = 99;
    void hc.connect();
    await wait(6000);
    const shown = get(hc.connecting);
    expect(shown).toMatchObject({ isOn: true, code: { code: 'DEMO-CODE' } });
    // That page is gone, and the reader says yes meanwhile.
    hc.stop();
    await wait(60_000);
    site.pending = 0;
    const again = make();
    await again.load();
    await wait(100);
    expect(get(again.connecting)).toEqual(shown);
    await wait(1500);
    expect(get(again.account)?.name).toBe('demo_reader');
    expect(get(again.connecting)).toEqual({ isOn: false });
    expect(asked('device')).toBe(1);
    again.stop();
  });

  test('in two tabs brings one yes to both', async () => {
    await hc.disconnect();
    site.pending = 2;
    void hc.connect();
    await wait(100);
    const other = make();
    await other.load();
    await wait(20_000);
    expect([get(hc.account)?.name, get(other.account)?.name]).toEqual(['demo_reader', 'demo_reader']);
    other.stop();
  });

  test('that was let in, but not who it is, is asked for that at the next start', async () => {
    await hc.disconnect();
    site.answers.set('BardMe', () => new Response('{}', { status: 500 }));
    const done = hc.connect();
    await wait(6000);
    await done;
    expect(get(hc.account)).toBeNull();
    expect(get(hc.connecting)).toMatchObject({ isOn: false, problem: { why: 'offline' } });
    site.answers.clear();
    const again = make();
    await again.load();
    await wait(100);
    expect(get(again.account)?.name).toBe('demo_reader');
    again.stop();
  });

  test('that was called off, or came too late, is over', async () => {
    await hc.disconnect();
    site.pending = 999;
    void hc.connect();
    await wait(6000);
    await hc.cancelConnect();
    expect(get(hc.connecting)).toEqual({ isOn: false });
    const next = make();
    await next.load();
    await wait(6000);
    expect(get(next.connecting)).toEqual({ isOn: false });
    void next.connect();
    await wait(100);
    next.stop();
    await wait(3_600_000);
    const later = make();
    await later.load();
    await wait(2000);
    expect(get(later.connecting)).toMatchObject({ isOn: false, problem: { why: 'late' } });
    later.stop();
  });

  test('that Hardcover ended is said, and nothing more is sent', async () => {
    await hc.choose('b', match);
    site.access = site.refresh = 'gone';
    await expect(hc.look('b')).rejects.toMatchObject({ why: 'signin' });
    expect(get(hc.account)).toBeNull();
    expect(get(hc.signedOut)).toBe(true);
  });
});

describe('a status', () => {
  beforeEach(() => hc.choose('b', match));

  test('goes to Hardcover only when the reader wants that', async () => {
    expect(await hc.setStatus('b', { status: WANT }, false)).toBe('here');
    expect(site.entries).toEqual([]);
    expect(state()).toMatchObject({ shelf: { status: WANT }, there: null, waits: false });
    expect(await hc.setStatus('b', { status: READING, startedOn: '2026-12-01' }, true)).toBe('sent');
    expect(site.entries[0]).toMatchObject({ status_id: READING });
    expect(state()).toMatchObject({ there: READING, waits: false });
  });

  test('read marks the book finished in Bard, reading takes that back', async () => {
    move(HOUR);
    await hc.setStatus('b', { status: READ, finishedOn: '2026-12-30' }, false);
    expect(marked).toHaveBeenLastCalledWith('b', true);
    await hc.setStatus('b', { status: READING }, false);
    expect(marked).toHaveBeenLastCalledWith('b', false);
    await hc.setStatus('b', { status: PAUSED }, false);
    expect(marked).toHaveBeenCalledTimes(2);
  });

  test('waits for a connection, also over a restart, and goes once', async () => {
    site.offline = true;
    expect(await hc.setStatus('b', { status: READING }, true)).toBe('later');
    expect(state().waits).toBe(true);
    hc = make();
    await hc.load();
    site.offline = false;
    await hc.sync();
    await hc.sync();
    expect(state()).toMatchObject({ there: READING, waits: false });
    expect(asked('BardAdd')).toBe(1);
  });

  test('stars that wait go along with what is said after them', async () => {
    site.offline = true;
    expect(await hc.setStatus('b', { status: READ, rating: 4 }, true)).toBe('later');
    hc = make();
    await hc.load();
    await hc.setStatus('b', { status: READ, finishedOn: '2026-12-30' }, true);
    site.offline = false;
    await hc.sync();
    expect(site.entries[0]).toMatchObject({ status_id: READ, rating: 4 });
  });

  test('that Hardcover refuses is an error and is not sent again', async () => {
    site.answers.set('BardAdd', () => new Response(JSON.stringify({ data: { insert_user_book: { error: 'no' } } })));
    await expect(hc.setStatus('b', { status: READING }, true)).rejects.toMatchObject({ why: 'refused' });
    expect(state()).toMatchObject({ waits: false, shelf: { status: READING } });
    expect(get(hc.problems).b).toBe('refused');
  });

  test('the one chosen last counts, when the first is still on its way', async () => {
    const first = hc.setStatus('b', { status: READING }, true);
    const second = hc.setStatus('b', { status: PAUSED }, true);
    await Promise.all([first, second]);
    expect(site.entries[0]!.status_id).toBe(PAUSED);
    expect(state()).toMatchObject({ there: PAUSED, waits: false });
  });

  test('in Bard follows what is read and finished', () => {
    expect(state().shelf).toBeNull();
    move(HOUR);
    expect(state().shelf).toEqual({ status: READING });
    move(HOUR, { finished: true });
    expect(state().shelf).toEqual({ status: READ });
  });
});

describe('the question', () => {
  test('comes when a matched book is finished here, once', async () => {
    await hc.choose('b', match);
    move(HOUR, { finished: true });
    await wait(0);
    expect(get(hc.question)).toEqual({ bookId: 'b', status: READ });
    await hc.dismiss();
    expect(get(hc.question)).toBeNull();
    move(HOUR, { finished: false });
    move(HOUR, { finished: true });
    expect(get(hc.question)).toBeNull();
  });

  test('comes when it was read for a minute, not for a look', async () => {
    await hc.choose('b', match);
    move(1000);
    await wait(30_000);
    move(31_000);
    expect(get(hc.question)).toBeNull();
    await wait(31_000);
    move(62_000);
    await wait(0);
    expect(get(hc.question)).toEqual({ bookId: 'b', status: READING });
    await hc.setStatus('b', { status: READING }, true);
    expect(get(hc.question)).toBeNull();
  });

  test('comes not for a book without a match, for another device, or without a sign-in', async () => {
    move(HOUR, { finished: true });
    expect(get(hc.question)).toBeNull();
    await hc.choose('c', match);
    move(HOUR, { finished: true, deviceId: 'there' }, 'c');
    expect(get(hc.question)).toBeNull();
    await hc.choose('b', match);
    expect(get(hc.question)).toEqual({ bookId: 'b', status: READ });
    await hc.disconnect();
    expect(get(hc.question)).toBeNull();
  });

  test('comes again after a restart when Hardcover still has the book as being read', async () => {
    await hc.choose('b', match);
    await hc.setStatus('b', { status: READING }, true);
    await wait(1000);
    move(HOUR, { finished: true });
    hc = make();
    await hc.load();
    expect(get(hc.question)).toEqual({ bookId: 'b', status: READ });
  });
});

describe('progress', () => {
  beforeEach(async () => {
    await hc.choose('b', match);
    await hc.setStatus('b', { status: READING }, true);
  });

  test('goes when the place has rested for a minute', async () => {
    move(HOUR);
    await wait(40_000);
    move(HOUR + 40_000);
    await wait(40_000);
    expect(asked('BardProgress')).toBe(0);
    await wait(21_000);
    expect(seconds()).toBe(3640);
    expect(state().sent).toBeCloseTo(0.101, 3);
  });

  test('goes every 15 minutes while the book goes on', async () => {
    for (let i = 0; i < 62; i++) {
      move(HOUR + i * 30_000);
      await wait(30_000);
    }
    expect(asked('BardProgress')).toBe(2);
  });

  test('goes at once when Bard leaves the screen', async () => {
    move(HOUR);
    hc.leave();
    await wait(0);
    expect(seconds()).toBe(3600);
  });

  test('does not go back by itself, but by hand', async () => {
    move(5 * HOUR);
    await wait(61_000);
    move(HOUR);
    await wait(61_000);
    expect(seconds()).toBe(18_000);
    expect(await hc.sendNow('b')).toBe('sent');
    expect(seconds()).toBe(3600);
  });

  test('stays here when that is chosen, when the book is not being read there, and when it is finished', async () => {
    await hc.setSending('b', false);
    move(HOUR);
    await wait(61_000);
    expect(asked('BardProgress')).toBe(0);
    await hc.setStatus('b', { status: PAUSED }, true);
    await hc.setSending('b', true);
    move(2 * HOUR);
    await wait(61_000);
    expect(asked('BardProgress')).toBe(0);
    await hc.setStatus('b', { status: READING }, true);
    move(10 * HOUR, { finished: true });
    await wait(61_000);
    expect(asked('BardProgress')).toBe(0);
  });

  test('that found no connection goes later', async () => {
    site.offline = true;
    move(HOUR);
    await wait(61_000);
    site.offline = false;
    await hc.sync();
    expect(seconds()).toBe(3600);
  });

  test('stops when the book was finished on the site', async () => {
    site.entries[0]!.status_id = READ;
    site.entries[0]!.user_book_reads[0]!.finished_at = '2026-12-30';
    move(HOUR);
    await wait(61_000);
    expect(state().there).toBe(READ);
    expect(asked('BardProgress')).toBe(0);
  });
});

describe('what the reader said stands', () => {
  beforeEach(() => hc.choose('b', match));

  test('no question right after another answer', async () => {
    await hc.setStatus('b', { status: READING }, true);
    move(1000);
    await wait(61_000);
    move(62_000);
    await hc.setStatus('b', { status: PAUSED }, true);
    move(63_000);
    await wait(0);
    expect(get(hc.question)).toBeNull();
  });

  test('a finished book may be one that was given up', async () => {
    move(HOUR, { finished: true });
    await wait(1000);
    await hc.setStatus('b', { status: STOPPED }, false);
    expect(get(hc.question)).toBeNull();
    expect(state().shelf).toEqual({ status: STOPPED });
  });

  test('no question about what Hardcover knows already', async () => {
    await hc.setStatus('b', { status: READING }, true);
    site.entries[0]!.status_id = READ;
    site.entries[0]!.user_book_reads[0]!.finished_at = '2026-12-29';
    move(HOUR, { finished: true });
    await wait(0);
    expect(get(hc.question)).toBeNull();
  });

  test('reading set on the site is noticed when the book goes on', async () => {
    await hc.setStatus('b', { status: WANT }, true);
    site.entries[0]!.status_id = READING;
    move(HOUR);
    await wait(0);
    move(HOUR + 1000);
    await wait(61_000);
    expect(seconds()).toBe(3601);
  });

  test('a book begun again is asked about, though it was at its end first', async () => {
    await hc.setStatus('b', { status: READ }, true);
    move(10 * HOUR, { finished: true });
    await wait(1000);
    move(1000, { finished: false });
    await wait(61_000);
    move(62_000);
    await wait(0);
    expect(get(hc.question)).toEqual({ bookId: 'b', status: READING });
  });
});

describe('a status that waits', () => {
  beforeEach(async () => {
    await hc.choose('b', match);
    site.offline = true;
    await hc.setStatus('b', { status: READING }, true);
    site.offline = false;
  });

  test('is not sent again by a second tab, after a later one', async () => {
    const tab = make();
    await tab.load();
    await hc.sync();
    await wait(1000);
    await hc.setStatus('b', { status: READ, finishedOn: '2026-12-30' }, true);
    await tab.sync();
    expect(site.entries[0]).toMatchObject({ status_id: READ });
    expect(site.entries[0]!.user_book_reads).toHaveLength(1);
  });

  test("goes to nobody else's shelf, and not after disconnecting", async () => {
    await hc.disconnect();
    const done = hc.connect();
    await wait(6000);
    await done;
    await wait(0);
    expect(site.entries).toEqual([]);
  });

  test('stays while Drive can not say whether another device chose later', async () => {
    vi.spyOn(console, 'warn').mockImplementationOnce(() => {});
    driveFails = true;
    await hc.sync();
    expect(site.entries).toEqual([]);
    driveFails = false;
    await hc.sync();
    expect(site.entries).toHaveLength(1);
  });
});

test('another match starts anew', async () => {
  await hc.choose('b', match);
  await hc.setStatus('b', { status: READING }, true);
  await hc.choose('b', { id: 102, title: 'Other', edition: null });
  expect(state()).toMatchObject({ match: { id: 102 }, there: null, sent: null });
  await hc.removeMatch('b');
  expect(state().match).toBeNull();
});

describe('what Hardcover says of a book', () => {
  beforeEach(() => hc.choose('b', match));

  test('is asked once, again when it is old or wanted, and stays without a connection', async () => {
    await hc.learn('b');
    expect(state().details).toMatchObject({ genres: ['Fantasy', 'Adventure'], moods: ['hopeful', 'dark'], narrators: ['Nia Voice'] });
    await hc.learn('b');
    expect(asked('BardDetails')).toBe(1);
    await hc.learn('b', true);
    await wait(31 * 86_400_000);
    site.offline = true;
    await expect(hc.learn('b')).rejects.toMatchObject({ why: 'offline' });
    expect(state().details?.genres).toHaveLength(2);
    expect(asked('BardDetails')).toBe(2);
  });

  test('goes with the match', async () => {
    await hc.learn('b');
    await hc.removeMatch('b');
    expect(state().details).toBeNull();
  });

  test('has the covers of its versions, those of the wanted kind first', async () => {
    expect((await hc.covers('b', 'ebook')).map((c) => c.id)).toEqual([-1013, -1012]);
    expect((await hc.covers('b', 'audio')).map((c) => c.id)).toEqual([-1012, -1013]);
    expect(await hc.covers('c', 'audio')).toEqual([]);
  });
});

describe('what a review of plan 5 found', () => {
  beforeEach(() => hc.choose('b', match));

  test('a reading that began again on the site gets its progress', async () => {
    await hc.setStatus('b', { status: READING }, true);
    move(9.7 * HOUR);
    await wait(61_000);
    expect(state().sent).toBeCloseTo(0.97);
    const entry = site.entries[0]!;
    entry.status_id = READ;
    entry.user_book_reads[0]!.finished_at = '2026-12-30';
    await hc.look('b');
    entry.status_id = READING;
    entry.user_book_reads.push({ id: 9999, started_at: '2026-12-30', finished_at: null, edition_id: 1012, progress_pages: null, progress_seconds: null });
    await hc.look('b');
    move(2 * HOUR);
    await wait(61_000);
    expect(seconds()).toBe(7200);
  });

  test('a guessed start leaves the start of an open reading alone', async () => {
    await hc.setStatus('b', { status: READING, startedOn: '2026-11-01' }, true);
    await hc.setStatus('b', { status: PAUSED }, true);
    await hc.setStatus('b', { status: READING, startedOn: '2026-12-30', guessed: ['startedOn'] }, true);
    expect(site.entries[0]!.user_book_reads.map((r) => r.started_at)).toEqual(['2026-11-01']);
  });

  test("an account that another tab connected doesn't get what was meant for the one before", async () => {
    await local.set('bard-hardcover-account', { id: 8, name: 'other' });
    expect(await hc.setStatus('b', { status: WANT }, true)).toBe('later');
    expect(get(hc.account)?.id).toBe(8);
    await hc.sync();
    expect(site.entries).toEqual([]);
    expect(state().waits).toBe(false);
  });

  test('one book that Hardcover fails on keeps no other waiting', async () => {
    await hc.choose('c', { ...match, id: 102, edition: null });
    site.offline = true;
    await hc.setStatus('b', { status: WANT }, true);
    await hc.setStatus('c', { status: WANT }, true);
    site.offline = false;
    site.answers.set('BardAdd', () => {
      site.answers.delete('BardAdd');
      return new Response('{}', { status: 500 });
    });
    await hc.sync();
    expect([state('b').waits, state('c').waits]).toEqual([true, false]);
  });

  test('details of another book or version are not shown', async () => {
    await hc.learn('b');
    const link = get(hc.links).b!;
    const other = { ...link, fields: { ...link.fields, match: { at: link.fields.match!.at, value: { ...match, id: 102 } } } };
    expect(hc.stateOf(link, undefined).details).not.toBeNull();
    expect(hc.stateOf(other, undefined).details).toBeNull();
  });
});
