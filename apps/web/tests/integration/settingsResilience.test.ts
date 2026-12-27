// @vitest-environment jsdom
/**
 * Plan 1.1 Task 9 (#24, plus the offline overrides cache deferred from
 * Task 2): an offline start never resets settings or overrides, locally or
 * in Drive.
 */
import { get } from 'svelte/store';
import { describe, expect, it, vi } from 'vitest';
import { saveOverrides } from '../../src/core/sync/settingsStore';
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
  // What BookMenu does after saving an override: rebuild from the cached trees.
  await app.ctx.loadCachedLibrary();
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

describe('settings changed on another device while this one is open', () => {
  /** What the other device does with Drive's file. */
  const elsewhere = (drive: FakeDrive, change: (s: Record<string, unknown>) => void): void => {
    const file = remoteSettings(drive);
    change(file);
    drive.writeAppData('settings.json', JSON.stringify(file));
  };
  const open = async (drive: FakeDrive, folders: string[] = [ids.root]) => {
    const app = await bootDevice(drive, newDevice('A'));
    await app.ctx.setRootIds(folders);
    return app;
  };

  it('a change here keeps the folder and the settings that another device has added', async () => {
    const drive = new FakeDrive();
    const { ctx } = await open(drive);
    elsewhere(drive, (s) => Object.assign(s, { libraryRootIds: [ids.root, 'added'], autoDeleteFinished: true }));
    await ctx.persistSettings({ ...get(settings), skipBackMs: 5_000 });
    const all = { libraryRootId: ids.root, libraryRootIds: [ids.root, 'added'], autoDeleteFinished: true, skipBackMs: 5_000 };
    expect(remoteSettings(drive)).toMatchObject(all);
    expect(get(settings)).toMatchObject(all);
    // And again, now that this device has written.
    elsewhere(drive, (s) => Object.assign(s, { libraryRootIds: [ids.root] }));
    await ctx.persistSettings({ ...get(settings), skipBackMs: 10_000 });
    expect(remoteSettings(drive)).toMatchObject({ libraryRootIds: [ids.root], skipBackMs: 10_000 });
  });

  it('keeps its folders when an older Bard has written the file without them', async () => {
    const drive = new FakeDrive();
    const { ctx } = await open(drive, [ids.root, 'second']);
    elsewhere(drive, (s) => {
      delete s.libraryRootIds;
      s.skipForwardMs = 45_000;
    });
    await ctx.syncSettings();
    expect(get(settings)).toMatchObject({ libraryRootId: ids.root, libraryRootIds: [ids.root, 'second'], skipForwardMs: 45_000 });
    await ctx.persistSettings({ ...get(settings), skipBackMs: 5_000 });
    expect(remoteSettings(drive)).toMatchObject({ libraryRootId: ids.root, libraryRootIds: [ids.root, 'second'], skipForwardMs: 45_000 });
  });

  it('a folder picked in an older Bard takes the place of the first', async () => {
    const drive = new FakeDrive();
    const { ctx } = await open(drive, [ids.root, 'second']);
    elsewhere(drive, (s) => {
      delete s.libraryRootIds;
      s.libraryRootId = 'picked';
    });
    await ctx.persistSettings({ ...get(settings), skipBackMs: 5_000 });
    expect(remoteSettings(drive)).toMatchObject({ libraryRootId: 'picked', libraryRootIds: ['picked', 'second'] });
    expect(ctx.getRootIds()).toEqual(['picked', 'second']);
  });

  it('a read that fails leaves the change for later, and writes nothing', async () => {
    const drive = new FakeDrive();
    const { ctx } = await open(drive);
    elsewhere(drive, (s) => (s.autoDeleteFinished = true));
    drive.offline = true;
    await ctx.persistSettings({ ...get(settings), skipBackMs: 5_000 });
    drive.offline = false;
    expect(remoteSettings(drive)).not.toHaveProperty('skipBackMs', 5_000);
    await ctx.syncSettings();
    expect(remoteSettings(drive)).toMatchObject({ autoDeleteFinished: true, skipBackMs: 5_000 });
  });
});
