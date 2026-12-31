// @vitest-environment jsdom
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appUpdate, dateOfVersion, lookForUpdate, troubleOf, updateNow, versionText, watchForAppUpdates } from '../../src/app/appUpdate';

const NEW = '26.1231.525';
const steps: string[] = [];
function make(over = {}) {
  const appUpdates = {
    version: async () => '26.1230.1',
    check: vi.fn(async (): Promise<string | null> => NEW),
    load: vi.fn(async (came: (part: number) => void) => (steps.push('load'), came(0.5), void steps.push(JSON.stringify(get(appUpdate))))),
    install: vi.fn(async () => void steps.push('install')),
    ...over,
  };
  return { appUpdates, controller: { pausePlaying: vi.fn(async () => void steps.push('pause')) } as never };
}

beforeEach(() => {
  steps.length = 0;
  appUpdate.set({ is: 'none' });
  vi.useFakeTimers();
});
afterEach(() => void vi.useRealTimers());

it('loads it, stores the place, and only then installs it', async () => {
  const ctx = make();
  expect(await lookForUpdate(ctx.appUpdates)).toBe(true);
  expect(ctx.appUpdates.load).not.toHaveBeenCalled(); // not before the listener asks
  await updateNow(ctx);
  expect(steps).toEqual(['load', JSON.stringify({ is: 'loading', version: NEW, part: 0.5 }), 'pause', 'install']);
  expect(get(appUpdate)).toEqual({ is: 'installing', version: NEW });
});

it('what plays goes on when it could not be loaded, and it can be tried again', async () => {
  const ctx = make({ load: vi.fn().mockRejectedValueOnce({ code: 'offline' }).mockResolvedValue(undefined) });
  await lookForUpdate(ctx.appUpdates);
  await updateNow(ctx);
  expect(get(appUpdate)).toEqual({ is: 'failed', version: NEW, why: 'offline' });
  expect(steps).toEqual([]);
  await lookForUpdate(ctx.appUpdates); // the same one: the message stays
  expect(get(appUpdate).is).toBe('failed');
  await updateNow(ctx);
  expect(steps).toEqual(['pause', 'install']);
});

it('a place that cannot be stored holds it up for a few seconds only', async () => {
  const ctx = make();
  ctx.controller = { pausePlaying: () => new Promise(() => {}) } as never;
  await lookForUpdate(ctx.appUpdates);
  const done = updateNow(ctx);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(ctx.appUpdates.install).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_500);
  await done;
  expect(ctx.appUpdates.install).toHaveBeenCalledOnce();
});

it('a look while one is on its way changes nothing, and a second tap neither', async () => {
  let end = (): void => {};
  const ctx = make({ load: vi.fn(() => new Promise<void>((r) => (end = r))) });
  await lookForUpdate(ctx.appUpdates);
  const done = updateNow(ctx);
  ctx.appUpdates.check.mockResolvedValue('27.101.5');
  await lookForUpdate(ctx.appUpdates);
  await updateNow(ctx);
  expect(get(appUpdate)).toMatchObject({ is: 'loading', version: NEW });
  expect(ctx.appUpdates.load).toHaveBeenCalledOnce();
  end();
  await done;
});

it('looks a while after the start, then every six hours, and again soon when it was offline', async () => {
  const { appUpdates } = make({ check: vi.fn(async () => null) });
  const stop = watchForAppUpdates(appUpdates);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(appUpdates.check).toHaveBeenCalledTimes(0);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(appUpdates.check).toHaveBeenCalledTimes(1);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(appUpdates.check).toHaveBeenCalledTimes(1);
  appUpdates.check.mockRejectedValueOnce('offline');
  await vi.advanceTimersByTimeAsync(7 * 3_600_000);
  expect(appUpdates.check).toHaveBeenCalledTimes(3); // six hours later, offline, and an hour after that
  stop();
  await vi.advanceTimersByTimeAsync(24 * 3_600_000);
  expect(appUpdates.check).toHaveBeenCalledTimes(3);
});

it('takes the trouble of either app, and nothing else', () => {
  expect([troubleOf('full'), troubleOf({ code: 'not-allowed' }), troubleOf(new Error('x')), troubleOf('other'), troubleOf(null)]).toEqual(['full', 'not-allowed', 'failed', 'failed', 'failed']);
});

it('reads the date in a version', () => {
  expect(dateOfVersion('26.1231.525')?.toISOString()).toBe('2026-12-31T05:25:00.000Z');
  expect(dateOfVersion('27.101.5')?.toISOString()).toBe('2027-01-01T00:05:00.000Z');
  expect(dateOfVersion('0.1.0')).toBeNull();
  expect(versionText('0.1.0')).toBe('0.1.0');
  expect(versionText('26.1231.525')).toMatch(/^December 3[01], 2026/);
});
