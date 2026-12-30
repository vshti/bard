// @vitest-environment jsdom
import { fireEvent, render } from '@testing-library/svelte';
import { get, readable } from 'svelte/store';
import { beforeEach, expect, test, vi } from 'vitest';
import { createHardcover, type Hardcover } from '../../src/app/hardcover';
import { SESSION_KEY } from '../../src/core/hardcover/signIn';
import { READING, WANT } from '../../src/core/hardcover/types';
import { FakeHardcover } from '../../src/dev/fakeHardcover';
import StatusSheet from '../../src/ui/components/hardcover/StatusSheet.svelte';
import { library } from '../../src/ui/stores/app';
import { Kv } from '../fakes/kv';

let site: FakeHardcover;
let hc: Hardcover;

beforeEach(async () => {
  site = new FakeHardcover();
  site.grant();
  const local = new Kv();
  await local.set(SESSION_KEY, { accessToken: site.access, refreshToken: site.refresh, expiresAt: Date.now() + 9e8 });
  await local.set('bard-hardcover-account', { id: 7, name: 'demo_reader' });
  hc = createHardcover({
    clientId: 'bard',
    fetchFn: site.fetch,
    local,
    remote: { get: async () => null, put: async () => ({ version: '1' }), del: async () => {}, list: async () => [] },
    now: () => new Date(),
    deviceId: 'here',
    hasDrive: () => false,
    records: readable({}),
    library: readable({ books: {} }),
    reached: () => null,
    markFinished: async () => {},
  });
  await hc.load();
  await hc.choose('b', { id: 101, title: 'The Lantern Road', edition: { id: 1012, format: 'audio', seconds: 36_000 } });
  library.set({ books: { b: { id: 'b', title: 'The Lantern Road', parts: [], seriesId: null } }, series: {} } as never);
});

const chosen = (): string | undefined => document.querySelector<HTMLInputElement>('input[type=radio]:checked')?.value;
const save = (): Promise<unknown> => fireEvent.submit(document.querySelector('form')!);

test('what was saved stays chosen, not what the question was about', async () => {
  render(StatusSheet, { hardcover: hc, bookId: 'b', proposed: READING });
  await vi.waitFor(() => expect(site.asked).toContain('BardEntry'));
  expect(chosen()).toBe(String(READING));
  await fireEvent.click(document.querySelector(`input[type=radio][value="${WANT}"]`)!);
  const before = site.asked.length;
  await save();
  await vi.waitFor(() => expect(site.entries[0]?.status_id).toBe(WANT));
  // It looks once more after saving, and fills the form from that.
  await vi.waitFor(() => expect(site.asked.slice(before).filter((a) => a === 'BardEntry').length).toBeGreaterThan(1));
  await new Promise((done) => setTimeout(done, 50));
  expect(chosen()).toBe(String(WANT));
});

test('a day that Bard guessed is still a guess when it is saved again', async () => {
  await hc.setStatus('b', { status: READING, startedOn: '2026-12-01', guessed: ['startedOn'] }, false);
  site.offline = true;
  render(StatusSheet, { hardcover: hc, bookId: 'b' });
  await vi.waitFor(() => expect(chosen()).toBe(String(READING)));
  await save();
  await vi.waitFor(() => expect(get(hc.links).b!.fields.todo?.value).toMatchObject({ startedOn: '2026-12-01', guessed: ['startedOn'] }));
});
