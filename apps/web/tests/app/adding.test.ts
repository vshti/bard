import { get, writable } from 'svelte/store';
import { beforeEach, expect, test, vi } from 'vitest';
import { createAdding, PIECE_BYTES, type Adding, type AddJob } from '../../src/app/adding';
import { DriveClient } from '../../src/core/drive/driveClient';
import type { Incoming, NewBook } from '../../src/core/library/adding';
import type { Library } from '../../src/core/types';
import { FakeDrive } from '../../src/dev/fakeDrive';

const ROOT = 'root-folder';
const bytesOf = (size: number): Uint8Array<ArrayBuffer> => new Uint8Array(size).map((_, i) => (i * 7) % 251);
const file = (name: string, size: number): Incoming => {
  const bytes = bytesOf(size);
  return { name, folders: [], size, piece: async (at, length) => new Blob([bytes.slice(at, at + length)]) };
};
const single = (f: Incoming): NewBook => ({ title: f.name, folder: false, files: [{ file: f, folders: [] }] });
const inFolder = (title: string, files: Incoming[], folders: string[] = []): NewBook => ({ title, folder: true, files: files.map((f) => ({ file: f, folders })) });

let drive: FakeDrive;
/** What a request meets before Drive; what it returns or throws is the answer. */
let before: (method: string, url: string, init?: RequestInit) => Response | Promise<Response> | void;
let after: (method: string) => void;
let adding: Adding;
let refresh: ReturnType<typeof vi.fn<() => Promise<unknown>>>;
let library: ReturnType<typeof writable<Library>>;

beforeEach(() => {
  drive = new FakeDrive();
  drive.addFolder('root', 'Books', ROOT);
  before = () => {};
  after = () => {};
  const fetchFn: typeof fetch = async (input, init) => {
    const method = init?.method ?? 'GET';
    const own = await before(method, String(input), init);
    if (own) return own;
    init?.signal?.throwIfAborted();
    const answer = await drive.fetch(input, init);
    after(method);
    return answer;
  };
  refresh = vi.fn(async () => {});
  library = writable({ rootId: ROOT, books: {}, series: {}, bookOrder: [], seriesOrder: [] } as unknown as Library);
  const client = new DriveClient({ getToken: async () => 'tok' }, fetchFn, { sleep: async () => {} } as never);
  adding = createAdding({ drive: client, library, refresh, sleep: async () => {} });
});

const childrenOf = (id: string) => [...(drive as unknown as { files: Map<string, ReturnType<FakeDrive['addFile']>> }).files.values()].filter((f) => f.parents.includes(id) && !f.trashed);
const over = async (): Promise<AddJob[]> => {
  await vi.waitFor(() => expect(get(adding.jobs).some((j) => j.state === 'waiting' || j.state === 'adding')).toBe(false));
  return get(adding.jobs);
};

test('a file of several pieces arrives as it is, and the library is looked at again', async () => {
  const f = file('Dune.m4b', 2 * PIECE_BYTES + 1234);
  adding.add([single(f)], ROOT);
  expect(await over()).toMatchObject([{ state: 'done', bytesDone: f.size, bytesTotal: f.size }]);
  const [there] = childrenOf(ROOT);
  expect(there).toMatchObject({ name: 'Dune.m4b', mimeType: 'audio/mp4' });
  expect(Buffer.compare(there!.bytes!, bytesOf(f.size))).toBe(0);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
});

test('a book of parts gets a folder, with the folders that were in it', async () => {
  adding.add([inFolder('Dune', [file('1.mp3', 10), file('2.mp3', 20)], ['cd 1'])], ROOT);
  await over();
  const [dune] = childrenOf(ROOT);
  const [cd] = childrenOf(dune!.id);
  expect([dune!.name, cd!.name, childrenOf(cd!.id).map((f) => f.name)]).toEqual(['Dune', 'cd 1', ['1.mp3', '2.mp3']]);
});

test('a connection lost on the way goes on from what Drive has', async () => {
  let pieces = 0;
  before = (method) => {
    if (method === 'PUT' && ++pieces === 2) throw new TypeError('Failed to fetch');
  };
  const f = file('Dune.m4b', 2 * PIECE_BYTES + 5);
  adding.add([single(f)], ROOT);
  expect((await over())[0]!.state).toBe('done');
  expect(Buffer.compare(childrenOf(ROOT)[0]!.bytes!, bytesOf(f.size))).toBe(0);
});

test('an answer lost after the last piece makes no second file', async () => {
  let lost = false;
  after = (method) => {
    if (method === 'PUT' && !lost) {
      lost = true;
      throw new TypeError('Failed to fetch');
    }
  };
  adding.add([single(file('Dune.m4b', 100))], ROOT);
  expect((await over())[0]!.state).toBe('done');
  expect(childrenOf(ROOT)).toHaveLength(1);
});

test('without a connection it ends some time, and a new try goes on with the same folder', async () => {
  before = (method) => {
    if (method === 'PUT') throw new TypeError('Failed to fetch');
  };
  adding.add([inFolder('Dune', [file('1.mp3', 10)])], ROOT);
  expect(await over()).toMatchObject([{ state: 'error', trouble: 'offline' }]);
  before = () => {};
  adding.retry(1);
  expect(await over()).toMatchObject([{ state: 'done' }]);
  expect(childrenOf(ROOT)).toHaveLength(1);
});

test('what is there already is not sent again, and one that was cut short goes on', async () => {
  const f = file('Dune.m4b', 10);
  drive.addFile(ROOT, { name: 'Dune.m4b', bytes: bytesOf(10) });
  const half = drive.addFolder(ROOT, 'Emma');
  drive.addFile(half.id, { name: '1.mp3', bytes: bytesOf(10) });
  adding.add([single(f), inFolder('Emma', [file('1.mp3', 10), file('2.mp3', 20)])], ROOT);
  expect((await over()).map((j) => j.state)).toEqual(['there', 'done']);
  expect(childrenOf(ROOT).map((n) => n.name).sort()).toEqual(['Dune.m4b', 'Emma']);
  expect(childrenOf(half.id).map((n) => n.name)).toEqual(['1.mp3', '2.mp3']);
});

test("another book's folder of that name is left alone", async () => {
  const other = drive.addFolder(ROOT, 'Dune');
  drive.addFile(other.id, { name: 'reader two.mp3', bytes: bytesOf(5) });
  adding.add([inFolder('Dune', [file('1.mp3', 10)])], ROOT);
  await over();
  expect(childrenOf(ROOT).map((n) => n.name).sort()).toEqual(['Dune', 'Dune (2)']);
  expect(childrenOf(other.id)).toHaveLength(1);
});

test('called off, only what it made goes to the trash; the next book goes on', async () => {
  const kept = drive.addFile(ROOT, { name: 'mine.m4b', bytes: bytesOf(3) });
  let sent = 0;
  before = (method) => {
    if (method === 'PUT' && ++sent === 2) adding.cancel(1);
  };
  adding.add([inFolder('Dune', [file('1.mp3', 10), file('2.mp3', 10)]), single(file('Emma.epub', 10))], ROOT);
  expect(await over()).toMatchObject([{ id: 2, state: 'done' }]);
  expect(childrenOf(ROOT).map((n) => n.name).sort()).toEqual(['Emma.epub', 'mine.m4b']);
  expect(drive.getFileRecord(kept.id)!.trashed).toBe(false);
});

test.each([
  ['a full Drive', 'full', () => void (drive.room = 5)],
  ['a folder that takes nothing', 'refused', () => void drive.closed.add(ROOT)],
])('%s is told as it is', async (_, trouble, make) => {
  make();
  adding.add([single(file('Dune.m4b', 10))], ROOT);
  expect(await over()).toMatchObject([{ state: 'error', trouble }]);
});

test('a file that is gone here is told as it is, and nothing of it is in Drive', async () => {
  const gone: Incoming = { ...file('Dune.m4b', 10), piece: async () => Promise.reject(new Error('gone')) };
  adding.add([single(gone)], ROOT);
  expect(await over()).toMatchObject([{ state: 'error', trouble: 'unreadable' }]);
  expect(childrenOf(ROOT)).toHaveLength(0);
});
