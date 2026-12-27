// @vitest-environment jsdom
/** Plan 3.2 Task 5: the real app on the real Android platform downloads through the native part, which is scripted. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { downloadStates, downloadedIds, library, platformHas, settings } from '../../src/ui/stores/app';
import { installOutsideTaps } from '../../src/ui/outsideTaps';
import { Phone, rest, wait } from './androidPhone';
import { BOOK } from './devices';
import { FakeDrive } from './fakeDrive';

const MIN = 60_000;
let phone: Phone;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(Date.parse('2026-12-24T10:00:00.000Z'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  location.hash = '#/';
  phone = new Phone(new FakeDrive());
});
afterEach(() => {
  phone.kill();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const state = () => get(downloadStates)[BOOK];
const book = () => get(library).books[BOOK]!;
async function download(): Promise<void> {
  await phone.ctx.downloads.download(book());
  await rest();
}

test('a book is asked for, shows how far it is, and is there', async () => {
  await phone.boot();
  expect(get(platformHas).downloads).toBe(true);
  await download();
  const total = book().parts.reduce((n, p) => n + p.size, 0);
  expect(phone.account.loading.get(BOOK)).toMatchObject({ title: book().title, files: book().parts.map((p) => p.fileId), total });
  phone.page.downloadGoes(BOOK, 1);
  await rest();
  expect(state()).toEqual({ state: 'downloading', bytesDone: 1, bytesTotal: total });
  phone.page.downloadEnds(BOOK);
  await rest();
  expect(state()).toEqual({ state: 'done', bytes: total });
  expect(get(downloadedIds).has(BOOK)).toBe(true);
});

test('a page that starts while a book loads shows it, and one that starts later has it', async () => {
  await phone.boot();
  await download();
  phone.kill();
  phone.account.loading.get(BOOK)!.done = 1;
  await phone.boot();
  expect(state()).toMatchObject({ state: 'downloading', bytesDone: 1 });
  phone.kill();
  phone.page.downloadEnds(BOOK);
  await phone.boot();
  expect(get(downloadedIds).has(BOOK)).toBe(true);
});

test('what went on with Bard away shows when it is back', async () => {
  await phone.boot();
  await download();
  await phone.leave();
  phone.page.downloadEnds(BOOK);
  await rest();
  expect(state()).toMatchObject({ state: 'downloading' });
  await phone.comeBack();
  expect(state()).toMatchObject({ state: 'done' });
});

test('Remove while it downloads leaves nothing', async () => {
  await phone.boot();
  await download();
  await phone.ctx.downloads.remove(BOOK);
  await rest();
  expect([state()!.state, phone.account.loading.size, get(downloadedIds).has(BOOK)]).toEqual(['none', 0, false]);
});

test('signing out ends what is under way and keeps whole books', async () => {
  await phone.boot();
  await download();
  phone.page.downloadEnds(BOOK);
  phone.account.loading.set('other', { bookId: 'other', state: 'downloading', done: 0, total: 1, files: [], title: '' });
  await rest();
  const out = phone.ctx.services.signOut();
  await wait(3_000);
  await out;
  expect([phone.account.loading.size, phone.account.whole.size]).toEqual([0, 1]);
});

test('a tap on the notification opens the Downloads screen, also when it starts Bard', async () => {
  await phone.boot();
  phone.page.tapDownload();
  await rest();
  const stop = installOutsideTaps(phone.ctx);
  expect(location.hash).toBe('#/downloads');
  location.hash = '#/';
  phone.page.tapDownload();
  await rest();
  expect(location.hash).toBe('#/downloads');
  stop();
});

/** It played on without the screens, to its end or not. */
async function hearAway(finished: boolean): Promise<void> {
  await phone.boot();
  await download();
  phone.page.downloadEnds(BOOK);
  await phone.open();
  await phone.toggle();
  phone.player.reach(MIN);
  await rest();
  await phone.leave();
  phone.native.hear(10 * MIN);
  if (finished) phone.native.kept = { ...phone.native.kept!, finished: true };
  await phone.comeBack();
  await wait(1_000);
}

test('a book that ended with the screens away loses its download when they are back, if so chosen', async () => {
  await phone.boot();
  await phone.ctx.persistSettings({ ...get(settings), autoDeleteFinished: true });
  phone.kill();
  await hearAway(true);
  expect(phone.account.whole.size).toBe(0);
});

test('and keeps it if not chosen, or not at its end', async () => {
  await hearAway(true);
  expect(phone.account.whole.size).toBe(1);
  phone.kill();
  phone = new Phone(new FakeDrive());
  await phone.boot();
  await phone.ctx.persistSettings({ ...get(settings), autoDeleteFinished: true });
  phone.kill();
  await hearAway(false);
  expect(phone.account.whole.size).toBe(1);
});

test('a book that is heard again, long finished, keeps it', async () => {
  await phone.boot();
  await phone.ctx.persistSettings({ ...get(settings), autoDeleteFinished: true });
  phone.kill();
  await hearAway(true);
  await download();
  phone.page.downloadEnds(BOOK);
  await phone.leave();
  phone.native.hear(12 * MIN);
  phone.native.kept = { ...phone.native.kept!, finished: true };
  await phone.comeBack();
  await wait(1_000);
  expect(phone.account.whole.size).toBe(1);
});
