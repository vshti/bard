// @vitest-environment jsdom
/**
 * Plan 1.1 Task 9 (#24, plus the offline overrides cache deferred from
 * Task 2): an offline start never resets settings or overrides, locally or
 * in Drive.
 */
import { get } from 'svelte/store';
import { expect, it, vi } from 'vitest';
import { TREE_KEY } from '../../src/core/library/scan';
import { saveOverrides } from '../../src/core/sync/settingsStore';
import type { DriveNode } from '../../src/core/types';
import { library, settings } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { bootDevice, newDevice } from './devices';
import { FakeDrive } from './fakeDrive';

function remoteSettings(drive: FakeDrive): Record<string, unknown> {
  return JSON.parse(drive.appData('settings.json')!.text) as Record<string, unknown>;
}

it("offline start + speed change doesn't overwrite remote settings", async () => {
  const drive = new FakeDrive();
  const device = newDevice('A');
  let app = await bootDevice(drive, device);
  await app.ctx.persistSettings({ ...get(settings), skipBackMs: 10_000 });
  expect(remoteSettings(drive).skipBackMs).toBe(10_000);

  drive.offline = true;
  app = await bootDevice(drive, device);
  expect(get(settings).skipBackMs).toBe(10_000); // from the local cache, not defaults
  await app.ctx.persistSettings({ ...get(settings), skipForwardMs: 45_000 });
  expect(get(settings).skipForwardMs).toBe(45_000); // applied locally

  // Meanwhile another device changes a different setting.
  drive.offline = false;
  const theirs = { ...remoteSettings(drive), autoDeleteFinished: true };
  drive.writeAppData('settings.json', JSON.stringify(theirs));
  expect(remoteSettings(drive).autoDeleteFinished).toBe(true);

  // Coming back: the next successful read happens before any write.
  app = await bootDevice(drive, device);
  // Theirs survives, and the change made offline is applied on top, once.
  expect(remoteSettings(drive)).toMatchObject({ skipBackMs: 10_000, autoDeleteFinished: true, skipForwardMs: 45_000 });
  expect(get(settings)).toMatchObject({ autoDeleteFinished: true, skipForwardMs: 45_000 });
});

it('offline relaunch keeps a merge override', async () => {
  const drive = new FakeDrive();
  const device = newDevice('A');
  const app = await bootDevice(drive, device);
  await saveOverrides(app.ctx.remote, (o) => o.merge.push(ids.dcc));
  // What BookMenu does after saving an override: rebuild from the cached tree.
  await app.ctx.buildFromTree((await app.ctx.local.get<DriveNode>(TREE_KEY))!);
  const mergedOnline = Object.values(get(library).books).filter((b) => b.title === 'Dungeon Crawler Carl');
  expect(mergedOnline).toHaveLength(1);

  drive.offline = true;
  await bootDevice(drive, device);
  const merged = Object.values(get(library).books).filter((b) => b.title === 'Dungeon Crawler Carl');
  expect(merged).toHaveLength(1);
  expect(merged[0]!.parts).toHaveLength(3);
});

it('a settings change made after going offline mid-session reaches Drive when back online', async () => {
  const drive = new FakeDrive();
  const app = await bootDevice(drive, newDevice('A'));
  drive.offline = true;
  await app.ctx.persistSettings({ ...get(settings), skipBackMs: 5_000 }); // must not throw
  expect(get(settings).skipBackMs).toBe(5_000);
  drive.offline = false;
  window.dispatchEvent(new Event('online'));
  await vi.waitFor(() => expect(remoteSettings(drive).skipBackMs).toBe(5_000));
});
