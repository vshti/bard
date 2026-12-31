// @vitest-environment jsdom
/** A book's own files go to Drive's trash, and only where Bard added them and nothing else goes unseen. */
import { get } from 'svelte/store';
import { beforeEach, expect, test, vi } from 'vitest';
import { controllerState, library } from '../../src/ui/stores/app';
import { ids } from '../fixtures/library-tree';
import { bootDevice, newDevice, openPlain, BOOK } from './devices';
import { FakeDrive } from './fakeDrive';
import type { BootedApp } from './harness';

let drive: FakeDrive;
let app: BootedApp;
beforeEach(async () => {
  drive = new FakeDrive();
  app = await bootDevice(drive, newDevice('A'));
});
const bookOf = (id: string) => get(library).books[id]!;
const plan = (id: string) => app.ctx.removing!.plan(bookOf(id));
const isTrashed = (id: string) => drive.getFileRecord(id)!.trashed;
const patches = () => drive.requests.filter((r) => r.method === 'PATCH' && !r.url.includes('/upload/')).length;
const parts = (id: string) => bookOf(id).parts.map((p) => p.fileId);

test('a file that Bard added goes, the playing stops, and Undo brings it back with its place', async () => {
  drive.addedByBard(BOOK);
  const book = bookOf(BOOK);
  await openPlain(app);
  await app.ctx.controller.seekBook(60_000);
  const what = await plan(BOOK);
  expect(what).toMatchObject({ way: 'bard', ids: [BOOK], folder: null, files: 1, bytes: 800_000_000, others: [] });
  await app.ctx.removing!.remove(book, what);
  expect(isTrashed(BOOK)).toBe(true);
  expect(get(controllerState)?.playing ?? false).toBe(false);
  await vi.waitFor(() => expect(get(library).books[BOOK]).toBeUndefined());
  await app.ctx.removing!.restore(book, what);
  expect(isTrashed(BOOK)).toBe(false);
  await vi.waitFor(() => expect(get(library).books[BOOK]).toBeDefined());
});

test('a folder that Bard made goes whole, and what else lies in it is named', async () => {
  drive.addedByBard(ids.alloy, ...parts(ids.alloy));
  // A cover that the listener has put there is theirs: it stays, and so does the folder.
  expect(await plan(ids.alloy)).toMatchObject({ way: 'bard', folder: null, files: 7, others: [] });
  drive.addedByBard('f-alloy-sidecars', 'f-alloy-opf', 'f-alloy-cover', ids.alloyMeta);
  const what = await plan(ids.alloy);
  expect(what).toMatchObject({ way: 'bard', ids: [ids.alloy], folder: 'The Alloy of Law (GraphicAudio)', files: 7 });
  expect([...what.others].sort()).toEqual(['cover.jpg', 'metadata.json', 'metadata.opf']);
  expect(what.driveUrl).toBe(`https://drive.google.com/drive/folders/${ids.alloy}`);
});

test("Bard's files in a folder of the listener's go without the folder", async () => {
  drive.addedByBard(...parts(ids.finalEmpire));
  const what = await plan(ids.finalEmpire);
  expect(what).toMatchObject({ way: 'bard', folder: null, files: 21 });
  expect(what.ids).toHaveLength(21);
  await app.ctx.removing!.remove(bookOf(ids.finalEmpire), what);
  expect(what.ids.every(isTrashed)).toBe(true);
  expect(isTrashed(ids.finalEmpire)).toBe(false);
});

test("a folder with something that isn't the book's stays, also when that came after the last look at the library", async () => {
  drive.addedByBard(ids.finalEmpire, ...parts(ids.finalEmpire));
  drive.addFile(ids.finalEmpire, { name: 'Tax return.xlsx' });
  expect(await plan(ids.finalEmpire)).toMatchObject({ way: 'bard', folder: null });
  drive.addedByBard(ids.alloy, ...parts(ids.alloy));
  drive.addFile(ids.alloy, { name: 'Another book.m4b' });
  expect(await plan(ids.alloy)).toMatchObject({ way: 'bard', folder: null });
});

test('what Bard did not add is only for Drive: nothing is sent', async () => {
  const what = await plan('f-wok-file');
  expect(what).toMatchObject({ way: 'drive', folder: 'Way of Kings', driveUrl: `https://drive.google.com/drive/folders/${ids.wayOfKings}` });
  await expect(app.ctx.removing!.remove(bookOf('f-wok-file'), what)).rejects.toThrow();
  // Of one book of several files, a single one that Bard didn't add is enough.
  drive.addedByBard(ids.alloy, ...parts(ids.alloy).slice(1));
  expect(await plan(ids.alloy)).toMatchObject({ way: 'drive' });
  expect(patches()).toBe(0);
});

test('a book beside others goes alone, and the library folder never', async () => {
  const [first] = Object.values(get(library).books).filter((b) => b.parts.some((p) => p.fileId === 'f-dcc-01'));
  drive.addedByBard(ids.dcc, ids.root, 'f-dcc-01', BOOK);
  expect(await plan(first!.id)).toMatchObject({ way: 'bard', ids: ['f-dcc-01'], folder: null });
  expect(await plan(BOOK)).toMatchObject({ way: 'bard', ids: [BOOK] });
});

test("somebody else's, a shortcut, and one that is gone already", async () => {
  drive.addedByBard(BOOK);
  drive.trashFile(BOOK);
  expect((await plan(BOOK)).way).toBe('gone');
  drive.getFileRecord('f-tww')!.sharedWithMe = true;
  expect((await plan('f-tww')).way).toBe('others');
  drive.addFile('f-far', { id: 'f-target', name: 'Linked.mp3', mimeType: 'audio/mpeg', bytes: new Uint8Array(500) });
  const link = drive.addFile(ids.root, { id: 'f-link', name: 'new', mimeType: 'application/vnd.google-apps.shortcut' });
  Object.assign(link, { size: '', shortcutDetails: { targetId: 'f-target', targetMimeType: 'audio/mpeg' } });
  drive.renameFile('f-link', 'Linked.mp3');
  drive.addedByBard('f-target', 'f-link');
  await app.ctx.refreshLibrary();
  expect((await plan('f-target')).way).toBe('linked');
});

test('one that did not go whole is asked again for the rest', async () => {
  const mine = parts(ids.finalEmpire);
  drive.addedByBard(...mine);
  const what = await plan(ids.finalEmpire);
  drive.trashFile(mine[0]!);
  const again = await plan(ids.finalEmpire);
  expect([what.files, again.files]).toEqual([21, 20]);
});
