// @vitest-environment jsdom
/**
 * Plan 1.6 Task 5: the one chapter of a book without chapters is called after
 * the book. The sheet must show what Save makes of it, so this runs the sheet
 * on the real `bookForEdit` and lays the saved change over the real entry.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { bookForEdit } from '../../src/app/bookForEdit';
import { applyToEntry, applyToLibrary, changeEdits, type BookEdits, type EditChange } from '../../src/core/library/edits';
import type { IndexEntry } from '../../src/core/library/index';
import type { Library } from '../../src/core/types';
import { editingBookId, library } from '../../src/ui/stores/app';
import EditHost from '../../src/ui/components/edit/EditHost.svelte';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

const FILE = 'ribbonwood_64k';
const TAG = 'Ribbonwood';
const KEY = 'f@0';

const RAW: Library = {
  rootId: 'root',
  books: {
    rbw: { id: 'rbw', kind: 'file', title: FILE, parts: [{ fileId: 'f', name: `${FILE}.m4b`, ext: 'm4b', size: 1 }], seriesId: null, seriesIndex: null, sidecars: {} },
  },
  series: {},
  top: [{ type: 'book', id: 'rbw' }],
};
const entryWith = (chapter: string): IndexEntry => ({
  bookId: 'rbw',
  partsKey: '',
  meta: { title: TAG },
  parts: [{ fileId: 'f', durationMs: 60_000 }],
  chapters: [{ title: chapter, startMs: 0 }],
});
const edits = (change: EditChange): BookEdits => changeEdits(undefined, 'rbw', change, new Date(0));

beforeEach(() => {
  vi.stubGlobal('confirm', () => true);
  library.set({ rootId: 'root', books: {}, series: {}, top: [] });
});
afterEach(() => {
  cleanup();
  editingBookId.set(null);
  vi.unstubAllGlobals();
});

const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const nameField = () => screen.getByLabelText<HTMLInputElement>('Name of chapter 1');
const openNames = () => fireEvent.click(screen.getByRole('button', { name: /^Chapter names/ }));
const typeTitle = (value: string) => fireEvent.input(screen.getByLabelText('Title'), { target: { value } });
async function rename(value: string): Promise<void> {
  await openNames();
  await fireEvent.input(nameField(), { target: { value } });
  await press('Done');
}

/** Works on the sheet; the chapter's name as the sheet shows it before Save, and as Bard shows it after. */
async function run(entry: IndexEntry, before: BookEdits | undefined, work: () => Promise<unknown>) {
  let after = before;
  let sent: EditChange | null = null;
  h.ctx = {
    services: {
      bookForEdit: async () =>
        bookForEdit('rbw', { raw: RAW, shown: applyToLibrary(RAW, before ? { rbw: before } : {}), entry, edits: before, provisional: false }),
      saveBookEdit: async (_: string, change: EditChange) => {
        sent = change;
        after = changeEdits(before, 'rbw', change, new Date(1000));
      },
    },
  };
  render(EditHost);
  editingBookId.set('rbw');
  await screen.findByLabelText('Title');
  await work();
  await openNames();
  const sheet = nameField().value;
  await press('Done');
  await press('Save');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  cleanup();
  return { sheet, bard: applyToEntry(entry, after, FILE).chapters[0]!.title, sent: sent as EditChange | null };
}

describe("the tag's title differs from the file's", () => {
  it('title edited: the chapter follows', async () => {
    const r = await run(entryWith(TAG), undefined, () => typeTitle('Better'));
    expect(r).toEqual({ sheet: 'Better', bard: 'Better', sent: { title: { value: 'Better' } } });
  });

  it("title reset: the chapter has the tag's title again", async () => {
    const r = await run(entryWith(TAG), edits({ title: { value: 'Better' } }), () => press('Reset title'));
    expect(r).toEqual({ sheet: TAG, bard: TAG, sent: { title: null } });
  });

  it('title edited and the chapter called by the old title: that is a name of its own', async () => {
    const r = await run(entryWith(TAG), undefined, async () => {
      await typeTitle('Better');
      await rename(TAG);
    });
    expect(r).toEqual({ sheet: TAG, bard: TAG, sent: { title: { value: 'Better' }, chapters: { [KEY]: { value: TAG } } } });
  });

  it('a name of its own stays when the title changes, also one like the old title', async () => {
    const before = edits({ chapters: { [KEY]: { value: TAG } } });
    const r = await run(entryWith(TAG), before, () => typeTitle('Better'));
    expect(r).toEqual({ sheet: TAG, bard: TAG, sent: { title: { value: 'Better' } } });
  });

  it('looking at the names changes nothing', async () => {
    const before = edits({ chapters: { [KEY]: { value: TAG } } });
    expect((await run(entryWith(TAG), before, async () => {})).sent).toBeNull();
  });
});

it('whatever was edited before and is changed now, sheet and Bard agree', async () => {
  const wrong: string[] = [];
  const stored: Array<EditChange | null> = [
    null,
    { title: { value: 'Better' } },
    { title: { value: FILE } }, // edited, to what it was anyway
    { chapters: { [KEY]: { value: TAG } } },
    { title: { value: 'Better' }, chapters: { [KEY]: { value: 'Mine' } } },
  ];
  for (const raw of [TAG, FILE, 'Whole book']) {
    for (const s of stored) {
      for (const title of [null, 'New', FILE, TAG]) {
        for (const name of [null, TAG, 'Mine']) {
          for (const nameFirst of name !== null && title !== null ? [false, true] : [false]) {
            const r = await run(entryWith(raw), s ? edits(s) : undefined, async () => {
              if (nameFirst) await rename(name!);
              if (title !== null) await typeTitle(title);
              if (name !== null && !nameFirst) await rename(name);
            });
            if (r.sheet !== r.bard) wrong.push(JSON.stringify({ raw, s, title, name, nameFirst, ...r }));
          }
        }
      }
    }
  }
  expect(wrong).toEqual([]);
}, 60_000);
