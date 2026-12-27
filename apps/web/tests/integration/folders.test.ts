// @vitest-environment jsdom
/** Plan 4.1 Task 2: several library folders in the real app: added, removed, shared between devices, and offline. */
import { get } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_KEY } from '../../src/app/settingsSync';
import { OLD_TOKEN_KEY, OLD_TREE_KEY, TREES_KEY, type KeptTrees } from '../../src/core/library/scan';
import { DEFAULT_SETTINGS, type Settings } from '../../src/core/sync/settingsStore';
import type { DriveNode } from '../../src/core/types';
import { controllerState, downloadedIds, folderNames, folderProblems, folderScans, library, libraryStatus, progressByBook, settings } from '../../src/ui/stores/app';
import { unavailableIds } from '../../src/ui/libraryView';
import { ids } from '../fixtures/library-tree';
import { BOOK, bootDevice, CREDS, newDevice, openPlain, remoteRecord, tokens, type Device } from './devices';
import { FakeDrive, MY_DRIVE_ID } from './fakeDrive';
import { bootTestApp, MemFs, type BootedApp } from './harness';

const SECOND = 'f-second';
const EBOOK = 'e-emma';
const LOOSE = 'f-loose';

let drive: FakeDrive;
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drive = new FakeDrive();
  drive.addFolder(MY_DRIVE_ID, 'More books', SECOND);
  drive.addFile(SECOND, { id: EBOOK, name: 'Emma.epub', mimeType: 'application/epub+zip', size: 0 });
  drive.addFile(SECOND, { id: LOOSE, name: 'Loose.mp3', mimeType: 'audio/mpeg', bytes: drive.getFileRecord('f-tww')!.bytes });
  folderProblems.set({ old: 'gone' });
});

const inDrive = (): Settings => JSON.parse(drive.appData('settings.json')!.text) as Settings;
const shown = (id: string): boolean => id in get(library).books;
const roots = (): string[] | undefined => get(library).roots?.map((r) => r.id);
const kept = async ({ ctx }: BootedApp): Promise<string[]> => Object.keys((await ctx.local.get<KeptTrees>(TREES_KEY))!.trees);
/** Boots without choosing a folder. */
const boot = (device: Device, over = {}) => bootTestApp({ drive, kv: device.kv, credentials: CREDS, tokens: tokens(), ...over });

/** Between the app and Drive, for `hold`. */
let through: ((url: string) => Promise<void>) | null = null;
beforeEach(() => {
  through = null;
  const real = drive.fetch;
  const fetch: typeof real = async (input, init) => {
    await through?.(decodeURIComponent(String(input)).replaceAll('+', ' '));
    return real(input, init);
  };
  Object.defineProperty(drive, 'fetch', { value: fetch });
});

/** Holds every request that `matches` until `open` is called. */
function hold(matches: (url: string) => boolean): { open: () => void; waiting: () => number } {
  let open!: () => void;
  let waiting = 0;
  const until = new Promise<void>((resolve) => (open = resolve));
  through = async (url) => {
    if (!matches(url)) return;
    waiting++;
    await until;
  };
  return { open, waiting: () => waiting };
}

it('two folders show the books of both, with one request for changes', async () => {
  const app = await bootDevice(drive, newDevice('A'));
  expect(shown(EBOOK)).toBe(false);
  await app.ctx.services.addLibraryFolder(SECOND);
  expect([shown(BOOK), shown(EBOOK), shown(LOOSE)]).toEqual([true, true, true]);
  expect(get(library)).toMatchObject({ rootId: ids.root, rootName: 'Audiobooks' });
  expect(get(library).roots!.map((r) => [r.name, r.location])).toEqual([['Audiobooks', 'Shared with me'], ['More books', 'My Drive']]);
  expect(get(library).roots![1]!.bookIds.sort()).toEqual([EBOOK, LOOSE]);
  expect([app.ctx.getRootIds(), app.ctx.getRootId()]).toEqual([[ids.root, SECOND], ids.root]);
  expect(inDrive()).toMatchObject({ libraryRootId: ids.root, libraryRootIds: [ids.root, SECOND] });
  expect(get(folderProblems)).toEqual({});

  drive.requests.length = 0;
  drive.renameFile(LOOSE, 'Tight.mp3');
  expect(await app.ctx.refreshLibrary()).toBe(true);
  expect(get(library).books[LOOSE]!.title).toBe('Tight');
  expect(drive.requests.filter((r) => r.url.includes('/changes?'))).toHaveLength(1);
});

it('a folder that is chosen already is not added again; My Drive goes by its real id', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  drive.requests.length = 0;
  await ctx.services.addLibraryFolder(ids.root);
  expect(drive.requests).toEqual([]);
  const root = { id: MY_DRIVE_ID, name: 'My Drive', mimeType: 'application/vnd.google-apps.folder' };
  drive.addFile('nowhere', root);
  await ctx.services.addLibraryFolder('root');
  await ctx.services.addLibraryFolder('root');
  expect(ctx.getRootIds()).toEqual([ids.root, MY_DRIVE_ID]);
});

it('removing a folder hides its books, deletes nothing, and adding it again brings the places back', async () => {
  const device = newDevice('A');
  const { ctx } = await bootDevice(drive, device);
  await ctx.services.addLibraryFolder(SECOND);
  await openPlain({ ctx } as BootedApp);
  await ctx.services.markFinished(LOOSE, true);
  await ctx.services.addBookmark(LOOSE, 1000, 'here');
  await ctx.services.saveBookEdit(LOOSE, { title: { value: 'Mine' } });
  await ctx.sync.flush();
  await ctx.edits.sync();
  await ctx.index.save();
  const files = (): string[] => [...drive['files'].values()].filter((f) => f.name !== 'settings.json').map((f) => `${f.id} ${f.name} ${f.modifiedTime} ${f.trashed}`);
  const before = files();
  expect(before.some((f) => f.includes(`progress/${LOOSE}.json`))).toBe(true);

  await ctx.services.removeLibraryFolder(SECOND);
  expect([shown(BOOK), shown(LOOSE), shown(EBOOK)]).toEqual([true, false, false]);
  expect(inDrive()).toMatchObject({ libraryRootId: ids.root, libraryRootIds: [ids.root] });
  await ctx.refreshLibrary();
  expect(files()).toEqual(before);
  // As a book that was deleted in Drive: its place is listed under "Unavailable".
  const state = { library: get(library), index: {}, progress: get(progressByBook), downloaded: get(downloadedIds) };
  expect(unavailableIds(state)).toEqual([LOOSE]);

  const again = await boot(device);
  expect([shown(BOOK), shown(LOOSE)]).toEqual([true, false]);
  await again.ctx.services.addLibraryFolder(SECOND);
  expect(get(library).books[LOOSE]!.title).toBe('Mine');
  expect(get(progressByBook)[LOOSE]?.finished).toBe(true);
  expect((await again.ctx.services.loadBookmarks(LOOSE)).map((b) => b.note)).toEqual(['here']);
});

it('the first folder can be removed, the last one not', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await expect(ctx.services.removeLibraryFolder(ids.root)).rejects.toThrow();
  expect(ctx.getRootIds()).toEqual([ids.root]);
  await ctx.services.addLibraryFolder(SECOND);
  await ctx.services.removeLibraryFolder(ids.root);
  expect(get(library)).toMatchObject({ rootId: SECOND, rootName: 'More books' });
  expect([shown(BOOK), shown(LOOSE)]).toEqual([false, true]);
  expect(inDrive()).toMatchObject({ libraryRootId: SECOND, libraryRootIds: [SECOND] });
  await ctx.services.removeLibraryFolder('unknown');
  expect(ctx.getRootIds()).toEqual([SECOND]);
});

it('a folder that could never be read can stay as the only one: nothing of the removed one shows', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await ctx.services.addLibraryFolder('f-nowhere');
  expect(get(folderProblems)).toEqual({ 'f-nowhere': 'gone' });
  await ctx.services.removeLibraryFolder(ids.root);
  expect(get(library).books).toEqual({});
});

it('a downloaded book of a removed folder stays on the device, and is downloaded when the folder is back', async () => {
  const device = newDevice('A');
  const fileSinks = new MemFs();
  let { ctx } = await bootDevice(drive, device, { fileSinks });
  await ctx.services.addLibraryFolder(SECOND);
  await ctx.downloads.download(get(library).books[LOOSE]!);
  await ctx.services.removeLibraryFolder(SECOND);
  ({ ctx } = await boot(device, { fileSinks }));
  expect(Object.keys((await ctx.downloads.usage()).perBook)).toEqual([LOOSE]);
  await ctx.services.addLibraryFolder(SECOND);
  ({ ctx } = await boot(device, { fileSinks }));
  expect([...get(downloadedIds)]).toEqual([LOOSE]);
});

describe('settings of an older Bard', () => {
  it('an account with only `libraryRootId` starts as before', async () => {
    drive.addFile('appDataFolder', { name: 'settings.json', text: JSON.stringify({ ...DEFAULT_SETTINGS, libraryRootId: ids.root }) });
    const { ctx } = await boot(newDevice('A'));
    expect([ctx.getRootIds(), shown(BOOK), get(libraryStatus)]).toEqual([[ids.root], true, 'ok']);
    expect(inDrive()).toEqual({ ...DEFAULT_SETTINGS, libraryRootId: ids.root });
  });

  it('it saves a setting, or picks another folder: no other folder is lost', async () => {
    const a = newDevice('A');
    await (await bootDevice(drive, a)).ctx.services.addLibraryFolder(SECOND);
    // It keeps what it doesn't know, as `loadSettings` has always done.
    drive.writeAppData('settings.json', JSON.stringify({ ...inDrive(), skipBackMs: 5000 }));
    let { ctx } = await boot(a);
    expect([get(settings).skipBackMs, ctx.getRootIds()]).toEqual([5000, [ids.root, SECOND]]);
    drive.writeAppData('settings.json', JSON.stringify({ ...inDrive(), libraryRootId: ids.dcc }));
    ({ ctx } = await boot(a));
    expect(ctx.getRootIds()).toEqual([ids.dcc, SECOND]);
    expect([shown(BOOK), shown('f-dcc-01'), shown(LOOSE)]).toEqual([false, true, true]);
  });
});

it('Setup picks another first folder; the rest stay', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await ctx.services.addLibraryFolder(SECOND);
  await ctx.setRootId(ids.dcc);
  expect(ctx.getRootIds()).toEqual([ids.dcc, SECOND]);
  await ctx.refreshLibrary();
  expect(roots()).toEqual([ids.dcc, SECOND]);
});

it('Setup picks a folder that is chosen already: it becomes the first', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await ctx.services.addLibraryFolder(SECOND);
  await ctx.setRootId(SECOND);
  expect([ctx.getRootIds(), ctx.getRootId()]).toEqual([[SECOND, ids.root], SECOND]);
  expect(inDrive()).toMatchObject({ libraryRootId: SECOND, libraryRootIds: [SECOND, ids.root] });
});

it('a chosen folder inside another that is deleted shows what is in it now', async () => {
  const device = newDevice('A');
  const { ctx } = await bootDevice(drive, device);
  drive.addFolder(SECOND, 'Inner', 'f-inner');
  await ctx.services.addLibraryFolder(SECOND);
  await ctx.services.addLibraryFolder('f-inner');
  // Moved out, then the outer one is deleted, and a book comes.
  drive.moveFile('f-inner', MY_DRIVE_ID);
  drive.deleteFile(SECOND);
  drive.addFile('f-inner', { id: 'f-new', name: 'New.mp3', mimeType: 'audio/mpeg', bytes: drive.getFileRecord('f-tww')!.bytes });
  drive.renameFile('f-new', 'Newer.mp3'); // `addFile` alone is no change
  await ctx.refreshLibrary();
  expect([shown('f-new'), shown(LOOSE), roots()]).toEqual([true, true, [ids.root, SECOND, 'f-inner']]);
  // Also at the next start, from what is kept.
  drive.offline = true;
  await boot(device);
  expect([shown('f-new'), shown(LOOSE)]).toEqual([true, true]);
});

it('the first start after the update shows the books at once, asks Drive nothing first, and scans nothing again', async () => {
  const device = newDevice('A');
  const first = await bootDevice(drive, device);
  const before = Object.keys(get(library).books).sort();
  // As the version before left it.
  const { token, trees } = (await first.ctx.local.get<KeptTrees>(TREES_KEY))!;
  const makeOld = async () => {
    await device.kv.del(TREES_KEY);
    await device.kv.set<DriveNode>(OLD_TREE_KEY, trees[ids.root]!);
    await device.kv.set(OLD_TOKEN_KEY, token);
    const { libraryRootIds: _, ...old } = (await device.kv.get<Settings>(SETTINGS_KEY))!;
    await device.kv.set(SETTINGS_KEY, old);
  };

  await makeOld();
  drive.offline = true;
  await boot(device);
  expect([Object.keys(get(library).books).sort(), get(libraryStatus)]).toEqual([before, 'offline']);
  expect(await device.kv.get(OLD_TREE_KEY)).toBeUndefined();

  await makeOld();
  // The service worker never comes, and so what would be asked of Drive later is not asked.
  const other = new FakeDrive(); // the apps started before still ask the first one
  await boot(device, { drive: other, awaitNetwork: false, awaitReady: () => new Promise<void>(() => {}) });
  expect([Object.keys(get(library).books).sort(), other.requests]).toEqual([before, []]);

  drive.offline = false;
  drive.requests.length = 0;
  await boot(device);
  expect(drive.requests.filter((r) => /in(%20|\+)parents/.test(r.url))).toEqual([]);
  expect(get(libraryStatus)).toBe('ok');
});

it('a second device gets the added folder at its next start, and loses a removed one', async () => {
  const [a, b] = [newDevice('A'), newDevice('B')];
  await bootDevice(drive, a);
  await bootDevice(drive, b);
  await (await boot(a)).ctx.services.addLibraryFolder(SECOND);
  const app = await boot(b);
  expect([shown(BOOK), shown(LOOSE), roots()]).toEqual([true, true, [ids.root, SECOND]]);
  expect(await kept(app)).toEqual([ids.root, SECOND]);
  await (await boot(a)).ctx.services.removeLibraryFolder(SECOND);
  await boot(b);
  expect([shown(LOOSE), roots()]).toEqual([false, [ids.root]]);
});

it('a folder deleted in Drive keeps its books and says so, until it is back', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await ctx.services.addLibraryFolder(SECOND);
  const record = drive.getFileRecord(SECOND)!;
  drive.deleteFile(SECOND);
  drive.renameFile(BOOK, 'Renamed.m4b');
  await ctx.refreshLibrary();
  expect([shown(LOOSE), get(library).books[BOOK]!.title, get(folderProblems)]).toEqual([true, 'Renamed', { [SECOND]: 'gone' }]);
  drive['files'].set(SECOND, record);
  await ctx.refreshLibrary();
  expect([shown(LOOSE), get(folderProblems)]).toEqual([true, {}]);
});

it('a folder added without a connection is kept, and its books come later', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  drive.offline = true;
  await ctx.services.addLibraryFolder(SECOND);
  expect([ctx.getRootIds(), shown(LOOSE), shown(BOOK), get(folderProblems)]).toEqual([[ids.root, SECOND], false, true, { [SECOND]: 'later' }]);
  drive.offline = false;
  await ctx.syncSettings();
  await ctx.refreshLibrary();
  expect([shown(LOOSE), get(folderProblems), inDrive().libraryRootIds]).toEqual([true, {}, [ids.root, SECOND]]);
});

it('changed on two devices, the last one counts, as a whole', async () => {
  const [a, b] = [newDevice('A'), newDevice('B')];
  await (await bootDevice(drive, a)).ctx.services.addLibraryFolder(SECOND);
  const { ctx } = await boot(b);
  drive.offline = true;
  await ctx.services.addLibraryFolder(ids.dcc); // the first stays as it was here
  drive.offline = false;
  drive.writeAppData('settings.json', JSON.stringify({ ...inDrive(), libraryRootId: ids.stormlight, libraryRootIds: [ids.stormlight] }));
  await ctx.syncSettings();
  expect(inDrive()).toMatchObject({ libraryRootId: ids.root, libraryRootIds: [ids.root, SECOND, ids.dcc] });
});

describe('while a refresh runs', () => {
  const CHANGES = (url: string): boolean => url.includes('/changes?');

  it('a folder that is removed does not come back', async () => {
    const app = await bootDevice(drive, newDevice('A'));
    await app.ctx.services.addLibraryFolder(SECOND);
    drive.renameFile(BOOK, 'Renamed.m4b');
    drive.deleteFile(SECOND);
    const held = hold(CHANGES);
    const running = app.ctx.refreshLibrary();
    await vi.waitFor(() => expect(held.waiting()).toBe(1));
    await app.ctx.services.removeLibraryFolder(SECOND);
    expect([shown(LOOSE), roots()]).toEqual([false, [ids.root]]); // at once
    held.open();
    await running;
    expect([shown(LOOSE), roots(), get(library).books[BOOK]!.title, get(folderProblems)]).toEqual([false, [ids.root], 'Renamed', {}]);
    await app.ctx.refreshLibrary();
    expect([shown(LOOSE), await kept(app)]).toEqual([false, [ids.root]]);
  });

  it('a folder that is added shows, and the first is not lost', async () => {
    const app = await bootDevice(drive, newDevice('A'));
    drive.renameFile(BOOK, 'Renamed.m4b');
    const held = hold(CHANGES);
    const running = app.ctx.refreshLibrary();
    await vi.waitFor(() => expect(held.waiting()).toBe(1));
    const adding = app.ctx.services.addLibraryFolder(SECOND);
    held.open();
    await Promise.all([running, adding]);
    expect([get(library).books[BOOK]!.title, shown(LOOSE), roots(), await kept(app)]).toEqual(['Renamed', true, [ids.root, SECOND], [ids.root, SECOND]]);
  });

  it('one that is removed while it is scanned for the first time never shows', async () => {
    const app = await bootDevice(drive, newDevice('A'));
    const held = hold((url) => url.includes(`'${SECOND}' in parents`));
    const adding = app.ctx.services.addLibraryFolder(SECOND);
    await vi.waitFor(() => expect(held.waiting()).toBe(1));
    const seen: boolean[] = [];
    const stop = library.subscribe(() => seen.push(shown(LOOSE)));
    await app.ctx.services.removeLibraryFolder(SECOND);
    held.open();
    await adding;
    stop();
    expect([seen.includes(true), app.ctx.getRootIds(), inDrive().libraryRootIds]).toEqual([false, [ids.root], [ids.root]]);
  });

  it('what was kept before it does not go over what it brought', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    await ctx.services.addLibraryFolder(SECOND);
    const real = ctx.scanner.cached.bind(ctx.scanner);
    let go!: () => void;
    const until = new Promise<void>((resolve) => (go = resolve));
    vi.spyOn(ctx.scanner, 'cached').mockImplementationOnce(async (rootIds) => {
      const old = structuredClone(await real(rootIds));
      await until;
      return old;
    });
    const removing = ctx.services.removeLibraryFolder(SECOND);
    drive.renameFile(BOOK, 'Renamed.m4b');
    await ctx.refreshLibrary();
    go();
    await removing;
    expect([get(library).books[BOOK]!.title, shown(LOOSE)]).toEqual(['Renamed', false]);
  });

  it('an older answer with the settings does not bring a removed one back', async () => {
    const device = newDevice('A');
    await (await bootDevice(drive, device)).ctx.services.addLibraryFolder(SECOND);
    const { ctx } = await boot(device);
    // The answer has the old list, and comes after the removal is done.
    const real = ctx.remote.get.bind(ctx.remote);
    let go!: () => void;
    const until = new Promise<void>((resolve) => (go = resolve));
    vi.spyOn(ctx.remote, 'get').mockImplementationOnce(async (name) => {
      const answer = await real(name);
      await until;
      return answer;
    });
    const syncing = ctx.syncSettings();
    const removing = ctx.services.removeLibraryFolder(SECOND);
    await vi.waitFor(() => expect(shown(LOOSE)).toBe(false)); // doesn't wait for Drive
    go();
    await Promise.all([syncing, removing]);
    expect([ctx.getRootIds(), inDrive().libraryRootIds]).toEqual([[ids.root], [ids.root]]);
    expect((await ctx.local.get<Settings>(SETTINGS_KEY))!.libraryRootIds).toEqual([ids.root]);
  });
});

describe('while settings are sent', () => {
  /** Holds the next write of the settings, before or after Drive has it. */
  function holdSettings(app: BootedApp): { go: () => void; waiting: () => boolean } {
    const real = app.ctx.remote.put.bind(app.ctx.remote);
    let go!: () => void;
    const until = new Promise<void>((resolve) => (go = resolve));
    let waiting = false;
    vi.spyOn(app.ctx.remote, 'put').mockImplementationOnce(async (name, text) => {
      waiting = true;
      await until;
      return real(name, text);
    });
    return { go, waiting: () => waiting };
  }

  it('a folder whose adding is only now sent, and that is removed meanwhile, does not come back', async () => {
    const device = newDevice('A');
    const app = await bootDevice(drive, device);
    drive.offline = true;
    await app.ctx.services.addLibraryFolder(SECOND);
    drive.offline = false;
    const held = holdSettings(app);
    const syncing = app.ctx.syncSettings();
    await vi.waitFor(() => expect(held.waiting()).toBe(true));
    const removing = app.ctx.services.removeLibraryFolder(SECOND);
    held.go();
    await Promise.all([syncing, removing]);
    expect([app.ctx.getRootIds(), inDrive().libraryRootIds]).toEqual([[ids.root], [ids.root]]);
    expect((await device.kv.get<Settings>(SETTINGS_KEY))!.libraryRootIds).toEqual([ids.root]);
    expect(await device.kv.get('settings-pending')).toBeUndefined();
  });

  it('two changes arrive in their order, and what another device changed stays', async () => {
    const device = newDevice('A');
    const app = await bootDevice(drive, device);
    drive.offline = true;
    await app.ctx.persistSettings({ ...get(settings), skipBackMs: 5000 });
    drive.offline = false;
    drive.writeAppData('settings.json', JSON.stringify({ ...inDrive(), autoDeleteFinished: true }));
    const held = holdSettings(app);
    const first = app.ctx.syncSettings();
    await vi.waitFor(() => expect(held.waiting()).toBe(true));
    const second = app.ctx.persistSettings({ ...get(settings), skipForwardMs: 45_000 });
    const third = app.ctx.persistSettings({ ...get(settings), skipForwardMs: 60_000 });
    held.go();
    await Promise.all([first, second, third]);
    const all = { skipBackMs: 5000, skipForwardMs: 60_000, autoDeleteFinished: true };
    expect(inDrive()).toMatchObject(all);
    expect(get(settings)).toMatchObject(all);
    expect(await device.kv.get('settings-pending')).toBeUndefined();
  });

  it('a change is kept on the device though Drive does not answer', async () => {
    const device = newDevice('A');
    const app = await bootDevice(drive, device);
    const held = holdSettings(app);
    const first = app.ctx.persistSettings({ ...get(settings), skipBackMs: 5000 });
    await vi.waitFor(() => expect(held.waiting()).toBe(true));
    const second = app.ctx.persistSettings({ ...get(settings), skipForwardMs: 45_000 });
    await vi.waitFor(async () => expect(await device.kv.get('settings-pending')).toMatchObject({ skipBackMs: 5000, skipForwardMs: 45_000 }));
    held.go();
    await Promise.all([first, second]);
    expect(inDrive()).toMatchObject({ skipBackMs: 5000, skipForwardMs: 45_000 });
  });
});

it('a write of the settings that never ends holds up nothing for longer than a minute', async () => {
  const app = await bootDevice(drive, newDevice('A'));
  drive.writeAppData('settings.json', JSON.stringify({ ...inDrive(), autoDeleteFinished: true }));
  hold((url) => url.includes('uploadType=media'));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    let isOver = false;
    void app.ctx.persistSettings({ ...get(settings), skipBackMs: 5000 }).then(() => (isOver = true));
    await vi.waitFor(() => expect(get(settings).autoDeleteFinished).toBe(true)); // what another device changed shows at once
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(isOver).toBe(true);
    expect(await app.ctx.local.get('settings-pending')).toMatchObject({ skipBackMs: 5000 });
  } finally {
    vi.useRealTimers();
  }
});

it('clearing the cache during a refresh scans all folders again too', async () => {
  const app = await bootDevice(drive, newDevice('A'));
  const held = hold((url) => url.includes('/changes?'));
  const running = app.ctx.refreshLibrary();
  await vi.waitFor(() => expect(held.waiting()).toBe(1));
  drive.requests.length = 0;
  const clearing = app.ctx.services.clearCache();
  await new Promise((resolve) => setTimeout(resolve, 20)); // so that it has cleared, if it doesn't wait
  expect(await app.ctx.local.get('library-index')).toBeDefined(); // all or nothing: Bard may be closed meanwhile
  held.open();
  await Promise.all([running, clearing]);
  expect(drive.requests.some((r) => /in(%20|\+)parents/.test(r.url))).toBe(true);
  expect(shown(BOOK)).toBe(true);
});

it('clearing the cache scans all folders again', async () => {
  const app = await bootDevice(drive, newDevice('A'));
  await app.ctx.services.addLibraryFolder(SECOND);
  drive.requests.length = 0;
  await app.ctx.services.clearCache();
  expect([shown(BOOK), shown(LOOSE), await kept(app)]).toEqual([true, true, [ids.root, SECOND]]);
  expect(drive.requests.some((r) => r.url.includes('/changes?'))).toBe(false);
});

it('writes nothing to Drive but its own files', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await ctx.services.addLibraryFolder(SECOND);
  await ctx.services.removeLibraryFolder(ids.root);
  const writes = drive.requests.filter((r) => r.method !== 'GET' && !r.url.includes('oauth2'));
  expect(writes.every((r) => r.url.includes('/upload/'))).toBe(true);
  expect(remoteRecord(drive)).toBeNull();
});

describe('no chosen folder can be read, and nothing is kept of them', () => {
  let fixed = (): void => {};
  /** A device that knows the settings of the account, and nothing else. */
  async function freshDevice(break_: () => void): Promise<BootedApp> {
    await bootDevice(drive, newDevice('A'));
    break_();
    return boot(newDevice('B'));
  }

  it('gone: the problem is told, and not that Drive could not be reached', async () => {
    await freshDevice(() => drive.deleteFile(ids.root));
    expect([get(folderProblems), get(libraryStatus), get(library).books]).toEqual([{ [ids.root]: 'gone' }, 'ok', {}]);
  });

  it('an error of Drive for the folder alone: it is told too, and goes once it answers', async () => {
    const app = await freshDevice(() => {
      const real = drive.fetch;
      let fails = true;
      const fetch: typeof real = async (input, init) =>
        fails && String(input).includes(`/files/${ids.root}?`) ? new Response('{}', { status: 400 }) : real(input, init);
      Object.defineProperty(drive, 'fetch', { value: fetch });
      fixed = () => (fails = false);
    });
    expect([get(folderProblems), get(libraryStatus)]).toEqual([{ [ids.root]: 'later' }, 'ok']);
    fixed();
    await app.ctx.refreshLibrary();
    expect([get(folderProblems), shown(BOOK)]).toEqual([{}, true]);
  });
  it('without a connection it is only offline', async () => {
    const device = newDevice('A');
    const { ctx } = await bootDevice(drive, device);
    await ctx.local.del(TREES_KEY);
    drive.offline = true;
    await boot(device);
    expect([get(folderProblems), get(libraryStatus)]).toEqual([{}, 'offline']);
  });
});

it('the name a folder was picked by is kept on the device until it is removed', async () => {
  const device = newDevice('A');
  const { ctx } = await bootDevice(drive, device);
  await ctx.services.addLibraryFolder('f-nowhere', { name: 'Old shelf' });
  await boot(device);
  expect(get(folderNames)).toEqual({ 'f-nowhere': 'Old shelf' });
  await ctx.services.removeLibraryFolder('f-nowhere');
  expect(await device.kv.get('library-folder-names')).toEqual({});
});

it('adding says when the folder is chosen, and counts the folders that are scanned', async () => {
  const { ctx } = await bootDevice(drive, newDevice('A'));
  for (const id of ['f-in-1', 'f-in-2']) drive.addFolder(SECOND, id, id);
  const seen: unknown[] = [];
  const stop = folderScans.subscribe((s) => seen.push(s[SECOND]));
  await ctx.services.addLibraryFolder(SECOND, { onChosen: () => seen.push(ctx.getRootIds().length) });
  stop();
  expect(seen).toEqual([undefined, 0, 2, 1, 2, undefined]);
});

it('a folder of someone else inside another one is not in My Drive', async () => {
  Object.assign(drive.addFolder('nowhere', 'Shared shelf', 'f-shelf'), { parents: [], sharedWithMe: true });
  drive.addFolder('f-shelf', 'Crime', 'f-crime');
  const { ctx } = await bootDevice(drive, newDevice('A'));
  await ctx.services.addLibraryFolder('f-crime');
  await ctx.services.addLibraryFolder(SECOND);
  expect(get(library).roots!.slice(1).map((r) => [r.name, r.location])).toEqual([['Crime', 'Shared with me'], ['More books', 'My Drive']]);
});

describe('removing the folder of the book that plays', () => {
  /** The book of `SECOND` plays and is 4 s in. */
  async function playing(device: Device, id = LOOSE): Promise<BootedApp> {
    const app = await bootDevice(drive, device, { settings: { followLastPosition: true } });
    await app.ctx.services.addLibraryFolder(SECOND);
    await app.ctx.openBook(get(library).books[id]!);
    await app.ctx.controller.togglePlay();
    app.player.emitState('playing');
    app.player.emitPosition(0, 4000);
    app.player.calls.length = 0;
    return app;
  }

  it('pauses it and saves its place, which is there when the folder is back', async () => {
    const device = newDevice('A');
    const { ctx, player } = await playing(device);
    await ctx.services.removeLibraryFolder(SECOND);
    expect(player.calls).toContain('pause');
    player.emitState('paused');
    await vi.waitFor(() => expect(get(controllerState)!.playing).toBe(false));
    await ctx.sync.flush();
    const again = await boot(device);
    await again.ctx.services.addLibraryFolder(SECOND);
    expect(await again.ctx.openBook(get(library).books[LOOSE]!)).toMatchObject({ kind: 'ok', record: { partFileId: LOOSE, partOffsetMs: 4000 } });
  });

  it('it plays on when another chosen folder has it too, or when it is not of that folder', async () => {
    drive.addFolder(SECOND, 'Inner', 'f-inner');
    drive.addFolder('f-inner', 'Deep', 'f-deep');
    drive.addFile('f-deep', { id: 'f-deep-1', name: 'Deep.mp3', mimeType: 'audio/mpeg', bytes: drive.getFileRecord('f-tww')!.bytes });
    const { ctx, player } = await playing(newDevice('A'), 'f-deep');
    await ctx.services.addLibraryFolder('f-inner');
    await ctx.services.removeLibraryFolder(SECOND);
    expect([shown(LOOSE), shown('f-deep')]).toEqual([false, true]);
    await ctx.services.removeLibraryFolder(ids.root);
    expect(player.calls).not.toContain('pause');
    expect(get(controllerState)!.playing).toBe(true);
  });

  it('a Play that still looks for its place does not start any more', async () => {
    const { ctx, player } = await playing(newDevice('A'));
    await ctx.controller.togglePlay();
    player.emitState('paused');
    player.calls.length = 0;
    const real = ctx.sync.open.bind(ctx.sync);
    let answer!: () => void;
    const until = new Promise<void>((resolve) => (answer = resolve));
    const asked = vi.spyOn(ctx.sync, 'open').mockImplementation(async (id) => {
      await until;
      return real(id);
    });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now + 60 * 60_000); // long enough ago to look first
    const play = ctx.controller.togglePlay();
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await ctx.services.removeLibraryFolder(SECOND);
    answer();
    await play;
    vi.mocked(Date.now).mockRestore();
    expect(player.calls).not.toContain('play');
  });
});

describe('a folder that another device added while this one was offline', () => {
  async function addedElsewhere(): Promise<BootedApp> {
    const app = await bootDevice(drive, newDevice('B'));
    drive.writeAppData('settings.json', JSON.stringify({ ...inDrive(), libraryRootId: ids.root, libraryRootIds: [ids.root, SECOND] }));
    return app;
  }
  const online = () => window.dispatchEvent(new Event('online'));

  it('is scanned once the settings are here', async () => {
    await addedElsewhere();
    const seen: unknown[] = [];
    const stop = folderScans.subscribe((s) => seen.push(s[SECOND]));
    online();
    await vi.waitFor(() => expect(shown(LOOSE)).toBe(true));
    stop();
    expect([seen.includes(0), get(folderProblems)]).toEqual([true, {}]);
  });

  it('with all folders read, coming back scans nothing', async () => {
    const { ctx } = await bootDevice(drive, newDevice('A'));
    const refresh = vi.spyOn(ctx, 'refreshLibrary');
    const synced = vi.spyOn(ctx, 'syncSettings');
    online();
    await synced.mock.results[0]!.value;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(refresh).not.toHaveBeenCalled();
  });
});
