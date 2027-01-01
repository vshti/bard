// @vitest-environment jsdom
/** An audiobook without chapters gets those that are announced in its text: in the player at once, and on every device. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { controllerState, foundChapters, indexEntries, library } from '../../src/ui/stores/app';
import { hasNoChapters } from '../../src/core/library/foundChapters';
import { bootDevice, newDevice } from './devices';
import { FakeDrive } from './fakeDrive';

beforeEach(() => void vi.spyOn(console, 'warn').mockImplementation(() => {}));
afterEach(() => vi.restoreAllMocks());

/** Chapter N in each third of each file. */
function write(drive: FakeDrive, bookId: string): number {
  const { parts } = get(library).books[bookId]!;
  const lengths = get(indexEntries)[bookId]!.parts;
  let n = 0;
  const transcript = {
    schemaVersion: 1,
    bookId,
    updatedAt: '2027-01-01T00:00:00.000Z',
    parts: parts.map(({ fileId, size }, i) => {
      const step = lengths[i]!.durationMs / 3;
      const lines = [0, 1, 2].flatMap((k) => [[k * step + 1, k * step + 2, `Chapter ${++n}.`], [k * step + 3, k * step + 4, 'And then a good many things happened, one after another, until it was late.']]);
      return { fileId, size, toMs: step * 3, whole: true, lines };
    }),
  };
  drive.putAppData(`transcripts/${bookId}.json`, JSON.stringify(transcript));
  return n;
}
const titles = (id: string): string[] => get(indexEntries)[id]!.chapters.map((c) => c.title);

test('found on one device while it is open, shown, renamed, removed, and on another device', async () => {
  const drive = new FakeDrive();
  let app = await bootDevice(drive, newDevice('A'));
  await vi.waitFor(() => expect(Object.values(get(indexEntries)).some((e) => hasNoChapters(e) && !e.unread)).toBe(true));
  const id = Object.values(get(indexEntries)).find((e) => hasNoChapters(e) && !e.unread && !e.durationEstimated)!.bookId;
  // Long enough that the chapters lie apart.
  const raw = app.ctx.books.rawEntry(id)!;
  const long = { ...raw, parts: raw.parts.map((p) => ({ ...p, durationMs: 3_600_000 })) };
  vi.spyOn(app.ctx.index, 'ensure').mockImplementation(async () => long);
  vi.spyOn(app.ctx.index, 'opening').mockImplementation((e) => e);
  app.ctx.books.addEntry(long);
  const before = titles(id);
  const count = write(drive, id);
  await app.ctx.openBook(get(library).books[id]!);
  await app.ctx.controller.seekBook(1_300_000);
  await app.ctx.spoken.sync();
  const state = app.ctx.chapterFinder.of(id);
  const seen: string[] = [];
  state.subscribe((s) => void seen.push(s.is));
  expect(seen.at(-1)).toBe('new');

  expect(await app.ctx.chapterFinder.find(id)).toBe(count);
  expect(titles(id)).toEqual(Array.from({ length: count }, (_, i) => `Chapter ${i + 1}`));
  expect(get(controllerState)).toMatchObject({ bookId: id, chapterIndex: 1, bookMs: 1_300_000 });
  await app.ctx.controller.nextChapter();
  expect(get(controllerState)!.chapterIndex).toBe(2);
  await vi.waitFor(() => expect(drive.appData('found-chapters.json')?.text).toContain('Chapter 2'));

  // A name of the listener's counts, as with any chapter.
  const { chapters } = await app.ctx.services.bookForEdit(id);
  expect(chapters).toHaveLength(count);
  await app.ctx.services.saveBookEdit(id, { chapters: { [chapters![1]!.key]: { value: 'The Mill' } } });
  expect(titles(id)[1]).toBe('The Mill');

  await app.ctx.chapterFinder.remove(id);
  expect(titles(id)).toEqual(before);
  expect(seen.at(-1)).toBe('off');
  expect(get(controllerState)).toMatchObject({ chapterIndex: 0 });
  // It doesn't come back by itself, but when it is asked for.
  await app.ctx.chapterFinder.catchUp();
  expect(titles(id)).toEqual(before);
  await app.ctx.chapterFinder.find(id);
  expect(titles(id)[1]).toBe('The Mill');
  await vi.waitFor(() => expect(drive.appData('found-chapters.json')?.text).toContain('Chapter 2'));

  app = await bootDevice(drive, newDevice('B'));
  await vi.waitFor(() => expect(get(foundChapters).books[id]?.files).toEqual(expect.objectContaining({ [raw.parts[0]!.fileId]: expect.any(Array) })));
});
