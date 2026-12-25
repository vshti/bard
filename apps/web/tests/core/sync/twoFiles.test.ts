/**
 * Plan 3.1, final review I2: two devices store a new book for the first time at once, and Drive then has two files of
 * one name. The real engine and the real Drive client over the fake Drive.
 */
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { DriveClient } from '../../../src/core/drive/driveClient';
import type { ProgressRecord } from '../../../src/core/sync/records';
import { driveAppDataStore, SyncEngine } from '../../../src/core/sync/syncEngine';
import { FakeDrive } from '../../../src/dev/fakeDrive';
import { BOOK, Kv, MIN, PROGRESS, START } from '../player/placeDevices';

let drive: FakeDrive;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
  drive = new FakeDrive();
});
afterEach(() => vi.useRealTimers());

function device(id: string, fetchFn: typeof fetch = drive.fetch) {
  const kv = new Kv();
  const client = new DriveClient({ getToken: async () => 'token' }, fetchFn);
  const engine = new SyncEngine(driveAppDataStore(client), kv, { id, name: id });
  /** Hears up to this minute, a minute later than whatever was heard before. */
  const hear = async (min: number) => {
    vi.setSystemTime(Date.now() + MIN);
    await engine.save({ bookId: BOOK, partFileId: 'f1', partOffsetMs: min * MIN, bookPositionMs: min * MIN, speed: 1, finished: false });
  };
  const opened = async () => {
    const result = await engine.open(BOOK);
    return result.kind === 'ok' ? result.record.partOffsetMs / MIN : result.kind;
  };
  return { kv, client, engine, hear, opened, list: () => client.appDataList('') };
}

/** The minutes in all files of the book in Drive. */
async function inDrive(): Promise<number[]> {
  const answer = await drive.fetch('https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&pageSize=1000');
  const { files } = (await answer.json()) as { files: Array<{ id: string; name: string }> };
  return files
    .filter((f) => f.name === PROGRESS)
    .map((f) => (JSON.parse(drive.getFileRecord(f.id)!.text!) as ProgressRecord).partOffsetMs / MIN);
}

/** Both have looked and found no file; each makes one. */
async function split() {
  const [phone, pc] = [device('phone'), device('pc')];
  const put = (d: typeof phone, min: number) =>
    d.client.appDataPut(PROGRESS, JSON.stringify({ ...(d.kv.map.get(`progress/${BOOK}`) as object), partOffsetMs: min * MIN, bookPositionMs: min * MIN }));
  await phone.hear(10);
  await pc.hear(10);
  await Promise.all([put(phone, 10), put(pc, 10)]);
  expect(await inDrive()).toEqual([10, 10]);
  return { phone, pc };
}

test('what one of them hears later reaches a new device, and the other one once it lists the files', async () => {
  const { phone, pc } = await split();
  await phone.hear(40);
  await phone.engine.flush();
  expect((await inDrive()).sort()).toEqual([10, 40]);
  expect(await device('ipad').opened()).toBe(40);
  await pc.list();
  expect(await pc.engine.open(BOOK)).toMatchObject({ kind: 'other-device', remote: { partOffsetMs: 40 * MIN, deviceId: 'phone' } });
});

test('forgetting the book deletes both files: it does not come back', async () => {
  const { phone, pc } = await split();
  await phone.hear(40);
  await phone.engine.flush();
  await pc.engine.forget(BOOK);
  expect(await inDrive()).toEqual([]);
  expect(await device('ipad').opened()).toBe('none');
});

test('an upload that lands after Forget is taken away again, and a place that another device wrote since stays', async () => {
  let land = (): void => {};
  const held = new Promise<void>((resolve) => (land = resolve));
  const late: typeof fetch = async (input, init) => {
    if (init?.method === 'POST') await held;
    return drive.fetch(input, init);
  };
  const phone = device('phone', late);
  await phone.hear(10);
  const flushing = phone.engine.flush();
  await vi.advanceTimersByTimeAsync(0);
  await phone.engine.forget(BOOK);
  const pc = device('pc');
  await pc.hear(30);
  await pc.engine.flush();
  expect(await inDrive()).toEqual([30]);
  land();
  await flushing;
  expect(await inDrive()).toEqual([30]);
  expect(await device('ipad').opened()).toBe(30);
});
