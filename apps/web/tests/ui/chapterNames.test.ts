// @vitest-environment jsdom
/**
 * Plan 1.6 Task 5: the chapter names inside the Edit book sheet. The tools
 * themselves are tested in chapterTools.test.ts, real typing in
 * e2e/editChapters.spec.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/svelte';
import { tick } from 'svelte';
import type { BookForEdit } from '../../src/app/services';
import { editingBookId, library } from '../../src/ui/stores/app';
import EditHost from '../../src/ui/components/edit/EditHost.svelte';

const h = vi.hoisted(() => ({ ctx: null as unknown }));
vi.mock('../../src/ui/stores/app', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/ui/stores/app')>();
  return { ...actual, getAppContext: () => h.ctx };
});

type Chapter = NonNullable<BookForEdit['chapters']>[number];
/** `current` where it differs from the original. */
const chapter = (i: number, original: string, current = original, key = `f@${i * 60_000}`): Chapter => ({ key, startMs: i * 60_000, original, current });

/** As in the mockup: Prologue, Part 1 - rbw … Part 10 - rbw, Epilogue. */
const TWELVE = ['Prologue', ...Array.from({ length: 10 }, (_, i) => `Part ${i + 1} - rbw`), 'Epilogue'];

function loaded(chapters: Chapter[] | null, title = { original: 'ribbonwood_64k', current: 'Ribbonwood' }): BookForEdit {
  return {
    ebook: false,
    title,
    author: { original: '', current: '' },
    series: { original: null, current: null },
    seriesIndex: { original: null, current: null },
    details: { description: { file: null, own: null }, narrator: { file: null, own: null }, genres: { file: null, own: null }, moods: { file: null, own: null }, year: { file: null, own: null } },
    coverEdited: false,
    seriesOptions: [],
    chapters,
    onlyChapter:
      chapters?.length === 1 && chapters[0]!.original === title.current
        ? { unedited: title.original, named: chapters[0]!.current !== title.current }
        : null,
  };
}

let saveBookEdit: ReturnType<typeof vi.fn>;
let confirm: ReturnType<typeof vi.fn>;

beforeEach(() => {
  saveBookEdit = vi.fn(async () => {});
  confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  library.set({ rootId: 'root', books: {}, series: {}, top: [] });
});

afterEach(() => {
  cleanup();
  editingBookId.set(null);
  vi.unstubAllGlobals();
});

const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) => fireEvent.click(button(name));
const row = () => screen.getByRole('button', { name: /^Chapter names/ });
const nameField = (n: number) => screen.getByLabelText<HTMLInputElement>(`Name of chapter ${n}`);
const box = (n: number) => screen.getByLabelText<HTMLInputElement>(`Select chapter ${n}`);
const names = () => screen.getAllByLabelText<HTMLInputElement>(/^Name of chapter/).map((f) => f.value);
const ticked = () => screen.getAllByLabelText<HTMLInputElement>(/^Select chapter/).flatMap((b, i) => (b.checked ? [i + 1] : []));
const view = () => screen.queryByRole('dialog', { name: 'Chapter names' });
const form = () => screen.queryByRole('dialog', { name: 'Edit book' });
const message = () => screen.getByRole('status').textContent;
/** What Save sent. */
const sent = () => saveBookEdit.mock.calls.map((c) => c.slice(1));

/** The field gets this text, with the cursor at `caret`. */
async function type(n: number, value: string, caret = value.length): Promise<void> {
  const f = nameField(n);
  f.value = value;
  f.setSelectionRange(caret, caret);
  await fireEvent.input(f);
}

async function openForm(chapters: Chapter[] | null, title?: BookForEdit['title']): Promise<void> {
  h.ctx = {
    services: { bookForEdit: async () => loaded(chapters, title), saveBookEdit, originalCover: async () => null },
    prepareCover: async () => null,
  };
  render(EditHost);
  editingBookId.set('rbw');
  await screen.findByLabelText('Title');
}

async function openView(chapters: Chapter[] = TWELVE.map((t, i) => chapter(i, t)), title?: BookForEdit['title']): Promise<void> {
  await openForm(chapters, title);
  await fireEvent.click(row());
  expect(view()).not.toBeNull();
}

async function range(from: number, to: number): Promise<void> {
  await press('Range');
  await fireEvent.click(box(from));
  await fireEvent.click(box(to));
}

describe('opening', () => {
  it('shows every chapter with its time and name, in the same sheet', async () => {
    await openView([...TWELVE.slice(0, 11).map((t, i) => chapter(i, t)), chapter(75, 'Epilogue', 'The End')]);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(form()).toBeNull();
    expect(names()).toEqual([...TWELVE.slice(0, 11), 'The End']);
    const items = screen.getAllByRole('listitem');
    expect(items[1]).toHaveTextContent('1:00');
    expect(items[11]).toHaveTextContent('1:15:00');
    expect(screen.getByText('0 of 12 selected')).toBeInTheDocument();
    expect(message()).toBe('Tick chapters to change several at once.');
    await waitFor(() => expect(button('Select all')).toHaveFocus());
  });

  it('one chapter is 1 chapter', async () => {
    await openForm([chapter(0, 'A')]);
    expect(row()).toHaveTextContent('1 chapter');
    expect(row()).toBeEnabled();
  });

  it('a book that was never read, offline: says so by the row', async () => {
    await openForm(null);
    expect(row()).toBeDisabled();
    expect(row()).toHaveAccessibleDescription("Connect to the internet to load this book's chapters.");
  });

  it('with chapters there is no such message', async () => {
    await openForm([chapter(0, 'A')]);
    expect(screen.queryByText(/Connect to the internet/)).toBeNull();
  });
});

describe('selecting', () => {
  it('single ones, all, none, and how many', async () => {
    await openView();
    await fireEvent.click(box(2));
    await fireEvent.click(box(5));
    expect(ticked()).toEqual([2, 5]);
    expect(screen.getByText('2 of 12 selected')).toBeInTheDocument();
    await fireEvent.click(box(2));
    expect(ticked()).toEqual([5]);
    await press('Select all');
    expect(ticked()).toHaveLength(12);
    expect(message()).toBe('All selected.');
    await press('Clear');
    expect(ticked()).toEqual([]);
    expect(screen.getByText('0 of 12 selected')).toBeInTheDocument();
  });

  it('Range: the first, then the last, either way round, and what was ticked stays', async () => {
    await openView();
    await fireEvent.click(box(1));
    await press('Range');
    expect(button('Range')).toHaveAttribute('aria-pressed', 'true');
    expect(message()).toBe('Tick the first chapter.');
    await fireEvent.click(box(8));
    expect(message()).toBe('Now tick the last chapter.');
    await fireEvent.click(box(6));
    expect(ticked()).toEqual([1, 6, 7, 8]);
    expect(message()).toBe('4 selected.');
    expect(button('Range')).toHaveAttribute('aria-pressed', 'false');
  });

  it('Range over ticked ones: they stay ticked, though a click unticks', async () => {
    await openView();
    await press('Select all');
    await range(3, 5);
    expect(ticked()).toHaveLength(12);
  });

  it('Shift-click goes on from the last click', async () => {
    await openView();
    await fireEvent.click(box(3));
    await fireEvent.click(box(6), { shiftKey: true });
    expect(ticked()).toEqual([3, 4, 5, 6]);
    await fireEvent.click(box(7), { shiftKey: true });
    expect(ticked()).toEqual([3, 4, 5, 6, 7]);
  });

  it('Shift-click with nothing before it is a plain click', async () => {
    await openView();
    await fireEvent.click(box(4), { shiftKey: true });
    expect(ticked()).toEqual([4]);
  });

  it('the tools need a selection', async () => {
    await openView();
    const tools = ['− 1', '+ 1', 'Apply', 'From start', 'From end', 'Reset selected'];
    for (const t of [...tools, 'Undo']) expect(button(t), t).toBeDisabled();
    await fireEvent.click(box(2));
    for (const t of tools) expect(button(t), t).toBeEnabled();
    await press('From end');
    expect(button('From end')).toHaveAttribute('aria-pressed', 'true');
    await fireEvent.click(box(2));
    for (const t of tools) expect(button(t), t).toBeDisabled();
    expect(button('From end')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('tools', () => {
  it('numbers: + 1, − 1, and from a number', async () => {
    await openView();
    await press('Select all');
    await press('+ 1');
    expect(names().slice(0, 3)).toEqual(['Prologue', 'Part 2 - rbw', 'Part 3 - rbw']);
    expect(message()).toBe('10 renumbered. 2 without a number left alone.');
    await press('− 1');
    expect(names()).toEqual(TWELVE);
    await fireEvent.input(screen.getByLabelText('Number from'), { target: { value: '21' } });
    await press('Apply');
    expect(names()[10]).toBe('Part 30 - rbw');
    await press('Clear');
    await fireEvent.click(box(3));
    await press('+ 1');
    expect(message()).toBe('1 renumbered.');
  });

  it('below 0: says so, changes nothing, and there is nothing to undo', async () => {
    await openView([chapter(0, 'Part 0'), chapter(1, 'Part 1')]);
    await press('Select all');
    await press('− 1');
    expect(names()).toEqual(['Part 0', 'Part 1']);
    expect(message()).toBe("Numbers can't go below 0. Nothing changed.");
    expect(button('Undo')).toBeDisabled();
  });

  it.each(['', '-1', '2.5', '1e30'])('number from "%s": asks for a whole number', async (value) => {
    await openView();
    await press('Select all');
    await fireEvent.input(screen.getByLabelText('Number from'), { target: { value } });
    await press('Apply');
    expect(message()).toBe('Enter a whole number first.');
    expect(names()).toEqual(TWELVE);
  });

  it("the mockup's walkthrough", async () => {
    await openView();
    await range(3, 11);
    await press('From end');
    expect(message()).toBe('Now edit any selected name. The others change at the same spot.');
    for (let n = 1; n <= 6; n++) await type(3, 'Part 2 - rbw'.slice(0, 12 - n));
    expect(names()).toEqual(['Prologue', 'Part 1 - rbw', ...Array.from({ length: 9 }, (_, i) => `Part ${i + 2}`), 'Epilogue']);
    expect(message()).toBe('Typing in 9 chapters at once.');
    await press('From start');
    expect(button('From end')).toHaveAttribute('aria-pressed', 'false');
    await type(3, ' 2', 0);
    await type(3, 'Chapter 2', 7);
    expect(names().slice(1, 4)).toEqual(['Part 1 - rbw', 'Chapter 2', 'Chapter 3']);
    await press('Undo');
    expect(names().slice(1, 4)).toEqual(['Part 1 - rbw', 'Part 2', 'Part 3']);
    expect(message()).toBe('Undone.');
    await press('Reset selected');
    expect(names()).toEqual(TWELVE);
    expect(message()).toBe('9 reset.');
  });

  it('names too short are counted; without Type in all only the one name changes', async () => {
    await openView([chapter(0, 'Chapter 1'), chapter(1, 'End'), chapter(2, 'Chapter 3')]);
    await press('Select all');
    await type(1, 'Chapter', 7);
    expect(names()).toEqual(['Chapter', 'End', 'Chapter 3']);
    await press('Undo');
    await press('From start');
    await type(1, 'Chapter', 7);
    expect(names()).toEqual(['Chapter', 'End', 'Chapter']);
    expect(message()).toBe('1 too short to change at this spot.');
    await press('From start'); // off again
    await type(1, 'X');
    expect(names()).toEqual(['X', 'End', 'Chapter']);
  });

  it('typing over selected text replaces the same places, also where they differ', async () => {
    await openView([chapter(0, 'Part 1'), chapter(1, 'Book 2')]);
    await press('Select all');
    await press('From start');
    const f = nameField(1);
    f.setSelectionRange(0, 4);
    await fireEvent(f, new InputEvent('beforeinput', { bubbles: true, inputType: 'insertText', data: 'P' }));
    await type(1, 'P 1', 1);
    expect(names()).toEqual(['P 1', 'P 2']);
  });
});

describe('Undo', () => {
  it('one tool, or one run of typing in one name, at a time', async () => {
    await openView([chapter(0, 'A 1'), chapter(1, 'B 2')]);
    await type(1, 'A 1x');
    await type(1, 'A 1xy');
    await type(2, 'B 2z');
    await type(1, 'A 1xyz');
    await press('Select all');
    await press('+ 1');
    await press('+ 1');
    const seen = [names()];
    while (!button('Undo').disabled) {
      await press('Undo');
      seen.push(names());
    }
    expect(seen).toEqual([
      ['A 3xyz', 'B 4z'],
      ['A 2xyz', 'B 3z'],
      ['A 1xyz', 'B 2z'],
      ['A 1xy', 'B 2z'],
      ['A 1xy', 'B 2'],
      ['A 1', 'B 2'],
    ]);
  });

  it('a tool that changed nothing is no step', async () => {
    await openView();
    await press('Select all');
    await press('Reset selected');
    await press('Apply'); // from 1, as they are
    expect(message()).toBe('10 renumbered. 2 without a number left alone.');
    expect(button('Undo')).toBeDisabled();
  });

  it('typing goes on as a new step after a tool and after Undo', async () => {
    await openView([chapter(0, 'A 1')]);
    await type(1, 'A 1x');
    await press('Undo');
    await type(1, 'A 1y');
    await press('Undo');
    expect(names()).toEqual(['A 1']);
    await fireEvent.click(box(1));
    await type(1, 'A 1y');
    await press('From end');
    await type(1, 'A 1yz');
    await press('Undo');
    expect(names()).toEqual(['A 1y']);
  });

  it('every press does something, also after Done has trimmed the names', async () => {
    await openView([chapter(0, 'A'), chapter(1, 'B')]);
    await type(1, 'A ');
    await type(2, 'B2');
    await type(1, 'A  ');
    await press('Done');
    await fireEvent.click(row());
    expect(names()).toEqual(['A', 'B2']);
    await press('Undo');
    expect(names()).toEqual(['A', 'B']);
    expect(button('Undo')).toBeDisabled();
  });

  it('lasts until the sheet closes, over Done; Cancel takes back only this visit', async () => {
    await openView([chapter(0, 'A'), chapter(1, 'B')]);
    await type(1, 'A2');
    await press('Done');
    await fireEvent.click(row());
    await type(2, 'B2');
    confirm.mockReturnValue(true);
    await press('Cancel');
    await fireEvent.click(row());
    expect(names()).toEqual(['A2', 'B']);
    await press('Undo');
    expect(names()).toEqual(['A', 'B']);
    expect(button('Undo')).toBeDisabled();
  });
});

describe('composed characters', () => {
  const E = '\u00e9';
  const setup = async () => {
    await openView([chapter(0, 'A 1'), chapter(1, 'A 2')]);
    await press('Select all');
    await press('From end');
  };
  const compose = async (f: HTMLInputElement, value: string) => {
    f.value = value;
    f.setSelectionRange(value.length, value.length);
    await fireEvent(f, new InputEvent('input', { bubbles: true, isComposing: true }));
  };

  it('reach the others once, when finished', async () => {
    await setup();
    const f = nameField(1);
    await fireEvent.compositionStart(f);
    await compose(f, 'A 1´');
    expect(names()).toEqual(['A 1´', 'A 2']);
    await compose(f, `A 1${E}`);
    expect(names()).toEqual([`A 1${E}`, 'A 2']);
    await fireEvent.compositionEnd(f);
    expect(names()).toEqual([`A 1${E}`, `A 2${E}`]);
    await fireEvent.input(f); // some browsers send one more
    expect(names()).toEqual([`A 1${E}`, `A 2${E}`]);
    await press('Undo');
    expect(names()).toEqual(['A 1', 'A 2']);
    expect(button('Undo')).toBeDisabled();
  });

  it('also when the text comes only after the end', async () => {
    await setup();
    const f = nameField(1);
    await fireEvent.compositionStart(f);
    await compose(f, 'A 1´');
    f.value = 'A 1';
    await fireEvent.compositionEnd(f);
    await type(1, `A 1${E}`);
    expect(names()).toEqual([`A 1${E}`, `A 2${E}`]);
  });

  it('also when the field loses focus meanwhile, or a tool is used', async () => {
    await setup();
    const f = nameField(1);
    await fireEvent.compositionStart(f);
    await compose(f, 'A 1k');
    await fireEvent.blur(f);
    expect(names()).toEqual(['A 1k', 'A 2k']);
    await fireEvent.compositionEnd(f);
    expect(names()).toEqual(['A 1k', 'A 2k']);
    await fireEvent.compositionStart(f);
    await compose(f, 'A 1ko');
    await press('+ 1');
    expect(names()).toEqual(['A 2ko', 'A 3ko']);
  });

  describe('a tool used meanwhile, without leaving the field, puts the old name back', () => {
    const start = async () => {
      await setup();
      const f = nameField(1);
      await fireEvent.compositionStart(f);
      await compose(f, 'A 1k');
      return f;
    };

    it.each(['Reset selected', 'Undo'])('%s: the field shows it, and typing goes on from it', async (tool) => {
      await start();
      await press(tool);
      expect(names()).toEqual(['A 1', 'A 2']);
      await fireEvent.compositionEnd(nameField(1)); // late, from the browser
      expect(names()).toEqual(['A 1', 'A 2']);
      await type(1, 'A 1x');
      expect(names()).toEqual(['A 1x', 'A 2x']);
    });

    it('Undo of an edit before it', async () => {
      await openView([chapter(0, 'A'), chapter(1, 'B')]);
      await type(2, 'B2');
      const f = nameField(1);
      await fireEvent.compositionStart(f);
      await compose(f, 'Ak');
      await press('Undo');
      expect(names()).toEqual(['A', 'B2']);
      await press('Done');
      await fireEvent.click(row());
      expect(names()).toEqual(['A', 'B2']);
    });

    it.each([
      ['Apply', 'A 5', 'A 1'],
      ['− 1', 'A 2', 'A 1'],
      ['+ 1', 'A 0', 'A 1'],
    ])('%s', async (tool, composed, back) => {
      await setup();
      await fireEvent.click(box(2));
      const f = nameField(1);
      await fireEvent.compositionStart(f);
      await compose(f, composed);
      await press(tool);
      expect(names()).toEqual([back, 'A 2']);
    });
  });

  it('over selected text: that is replaced in the others too', async () => {
    await openView([chapter(0, 'Part 1'), chapter(1, 'Book 2')]);
    await press('Select all');
    await press('From start');
    const f = nameField(1);
    f.setSelectionRange(0, 4);
    await fireEvent.compositionStart(f);
    f.value = 'P 1';
    f.setSelectionRange(1, 1);
    await fireEvent(f, new InputEvent('input', { bubbles: true, isComposing: true }));
    await fireEvent.compositionEnd(f);
    expect(names()).toEqual(['P 1', 'P 2']);
  });

  it('dropped again: nothing changed', async () => {
    await setup();
    const f = nameField(1);
    await fireEvent.compositionStart(f);
    await compose(f, 'A 1k');
    await compose(f, 'A 1');
    await fireEvent.compositionEnd(f);
    expect(button('Undo')).toBeDisabled();
    await press('Cancel');
    expect(confirm).not.toHaveBeenCalled();
    expect(form()).not.toBeNull();
  });

  it('Done takes what is being composed along, and Escape asks', async () => {
    await setup();
    const f = nameField(1);
    await fireEvent.compositionStart(f);
    await compose(f, 'A 1k');
    // The first Escape belongs to the keyboard.
    await fireEvent.keyDown(f, { key: 'Escape', isComposing: true });
    expect(confirm).not.toHaveBeenCalled();
    // Safari sends it after the end, marked only by this code.
    await fireEvent.keyDown(f, { key: 'Escape', keyCode: 229 });
    expect(confirm).not.toHaveBeenCalled();
    await press('Close');
    expect(confirm).toHaveBeenCalledTimes(1);
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ chapters: { 'f@0': { value: 'A 1k' }, 'f@60000': { value: 'A 2k' } } }]]);
  });
});

describe('Done, Cancel and Save', () => {
  it('Done keeps the names in the sheet; only Save stores them, and only changed ones', async () => {
    await openView([chapter(0, 'A'), chapter(1, 'B', 'B1'), chapter(2, 'C', 'C1'), chapter(3, 'D', 'D1')]);
    await type(1, ' A2 ');
    await type(2, 'B');
    await type(3, '  ');
    await press('Done');
    expect(form()).not.toBeNull();
    await waitFor(() => expect(row()).toHaveFocus());
    expect(saveBookEdit).not.toHaveBeenCalled();
    await fireEvent.click(row());
    expect(names()).toEqual(['A2', 'B', 'C', 'D1']); // blank: the original again
    expect(ticked()).toEqual([]);
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ chapters: { 'f@0': { value: 'A2' }, 'f@60000': null, 'f@120000': null } }]]);
    await waitFor(() => expect(form()).toBeNull());
  });

  it('a name typed and put back is no change', async () => {
    await openView([chapter(0, 'A'), chapter(1, 'B', 'B1')]);
    await type(1, 'A2');
    await type(1, 'A');
    await type(2, '');
    await type(2, 'B1');
    await press('Done');
    await press('Cancel');
    expect(confirm).not.toHaveBeenCalled();
    expect(form()).toBeNull();
  });

  it('goes with the other changes', async () => {
    await openForm([chapter(0, 'A'), chapter(1, 'B')]);
    await fireEvent.input(screen.getByLabelText('Title'), { target: { value: 'New' } });
    await fireEvent.click(row());
    await type(2, 'B2');
    await press('Done');
    expect(screen.getByLabelText('Title')).toHaveValue('New');
    await press('Save');
    expect(sent()).toEqual([[{ title: { value: 'New' }, chapters: { 'f@60000': { value: 'B2' } } }]]);
  });

  const ways: Array<[string, () => unknown]> = [
    ['Cancel', () => press('Cancel')],
    ['Escape', () => fireEvent.keyDown(window, { key: 'Escape' })],
    ['the cross', () => press('Close')],
    ['the backdrop', () => fireEvent.click(document.querySelector('.sheet-backdrop')!)],
  ];

  it.each(ways)('%s: back to the form, at once when nothing changed', async (_, leave) => {
    await openView();
    await fireEvent.click(box(1));
    await leave();
    expect(form()).not.toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(ways)('%s: at once too when only the visit before changed something', async (_, leave) => {
    await openView();
    await type(1, 'Start');
    await press('Done');
    await fireEvent.click(row());
    await leave();
    expect(confirm).not.toHaveBeenCalled();
    await fireEvent.click(row());
    expect(names()[0]).toBe('Start');
  });

  it.each(ways)('%s: asks, then drops only what was changed in this visit', async (_, leave) => {
    await openView([chapter(0, 'A'), chapter(1, 'B')]);
    await type(1, 'A2');
    await press('Done');
    await fireEvent.click(row());
    await type(2, 'B2');
    await leave();
    expect(confirm).toHaveBeenCalledWith('Discard your changes?');
    expect(names()).toEqual(['A2', 'B2']);
    confirm.mockReturnValue(true);
    await leave();
    expect(form()).not.toBeNull();
    await press('Save');
    expect(sent()).toEqual([[{ chapters: { 'f@0': { value: 'A2' } } }]]);
  });

  it('closing the sheet asks about chapter names kept with Done', async () => {
    await openView();
    await type(1, 'Start');
    await press('Done');
    await press('Cancel');
    expect(confirm).toHaveBeenCalledWith('Discard your changes?');
    expect(form()).not.toBeNull();
  });

  it('leaving the page closes it all, and asks about this visit too', async () => {
    const leave = () => fireEvent(window, new Event('hashchange'));
    await openView();
    await type(1, 'Start');
    await leave();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(view()).not.toBeNull();
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    await press('Undo');
    await leave();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

/** As a finger does: dragged by its header until the sheet goes out, at the side of this wide window. */
function dragOut(): void {
  const send = (name: string, x: number): void => {
    const e = new PointerEvent(name, { bubbles: true, clientX: x, pointerId: 1, pointerType: 'touch', buttons: 1 });
    document.querySelector('.sheet-head')!.dispatchEvent(e);
  };
  send('pointerdown', 0);
  send('pointermove', 100);
  send('pointerup', 100);
}
const goBack = () => fireEvent(window, new Event('hashchange'));
/** Longer than the sheet moves, out and back in. */
const gone = () => new Promise((done) => setTimeout(done, 1200));

describe('dragged out', () => {
  it('goes back to the form; with Back on the way, it closes it all and asks once', async () => {
    await openView();
    dragOut();
    await gone();
    expect(form()).not.toBeNull();
    await fireEvent.click(row());
    await type(1, 'Start');
    dragOut();
    await goBack();
    await gone();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(view()).not.toBeNull();
    confirm.mockReturnValue(true);
    dragOut();
    await goBack();
    await gone();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('chapters at the same time in one file', () => {
  const twins = () => [chapter(0, 'A'), chapter(1, 'B', 'B', 'f@9'), chapter(1, 'C', 'C', 'f@9')];

  it('show one name, as they are stored', async () => {
    await openView(twins());
    await type(2, 'New');
    expect(names()).toEqual(['A', 'New', 'New']);
    await press('Select all');
    await press('From end');
    await type(3, 'New!');
    expect(names()).toEqual(['A!', 'New!', 'New!']);
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ chapters: { 'f@0': { value: 'A!' }, 'f@9': { value: 'New!' } } }]]);
  });

  it('the field being typed in keeps its text, though both are typed in', async () => {
    await openView(twins());
    await press('Select all');
    await press('From end');
    await type(3, 'C!');
    expect(names()).toEqual(['A!', 'C!', 'C!']);
  });

  it("a new name counts, though it is the other one's original", async () => {
    await openView([chapter(1, 'B', 'X', 'f@9'), chapter(1, 'C', 'X', 'f@9')]);
    await type(1, 'C');
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ chapters: { 'f@9': { value: 'C' } } }]]);
  });

  it("one gets the other's original name: that is a new name for the pair", async () => {
    for (const [n, name] of [[2, 'C'], [3, 'B']] as const) {
      saveBookEdit.mockClear();
      await openView(twins());
      await type(n, name);
      expect(names()).toEqual(['A', name, name]);
      await press('Done');
      await press('Save');
      expect(sent()).toEqual([[{ chapters: { 'f@9': { value: name } } }]]);
      await waitFor(() => expect(form()).toBeNull());
      cleanup();
    }
  });

  it('a reset of one is one for both', async () => {
    await openView([chapter(1, 'B', 'X', 'f@9'), chapter(1, 'C', 'X', 'f@9')]);
    await fireEvent.click(box(1));
    await press('Reset selected');
    expect(names()).toEqual(['B', 'C']);
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ chapters: { 'f@9': null } }]]);
  });
});

describe('the one chapter of a book without chapters', () => {
  const title = { original: 'ribbonwood_64k', current: 'Ribbonwood' };
  const typeTitle = (value: string) => fireEvent.input(screen.getByLabelText('Title'), { target: { value } });

  it('follows the title being typed, and is not saved as a name', async () => {
    await openForm([chapter(0, 'Ribbonwood')], title);
    await typeTitle('Better');
    await fireEvent.click(row());
    expect(names()).toEqual(['Better']);
    await press('Done');
    await typeTitle('Best');
    await press('Save');
    expect(sent()).toEqual([[{ title: { value: 'Best' } }]]);
  });

  it('stays as it is while the title is blank', async () => {
    await openForm([chapter(0, 'Ribbonwood')], title);
    await typeTitle(' ');
    await fireEvent.click(row());
    expect(names()).toEqual(['Ribbonwood']);
  });

  it('keeps a name of its own', async () => {
    await openForm([chapter(0, 'Ribbonwood')], title);
    await fireEvent.click(row());
    await type(1, 'All of it');
    await press('Done');
    await typeTitle('Better');
    await fireEvent.click(row());
    expect(names()).toEqual(['All of it']);
    await press('Undo');
    expect(names()).toEqual(['Better']); // and not the title of back then
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ title: { value: 'Better' } }]]);
  });

  it('renamed before: a reset makes it follow again', async () => {
    await openForm([chapter(0, 'Ribbonwood', 'All of it')], title);
    await typeTitle('Better');
    await fireEvent.click(row());
    expect(names()).toEqual(['All of it']);
    await press('Select all');
    await press('Reset selected');
    expect(names()).toEqual(['Better']);
    await press('Done');
    await press('Save');
    expect(sent()).toEqual([[{ title: { value: 'Better' }, chapters: { 'f@0': null } }]]);
  });

  it('a chapter that only happens to be alone does not follow', async () => {
    await openForm([chapter(0, 'Whole book')], title);
    await typeTitle('Better');
    await fireEvent.click(row());
    expect(names()).toEqual(['Whole book']);
  });
});

it('500 chapters: typing in all of them takes under 100 ms a key', async () => {
  await openView(Array.from({ length: 500 }, (_, i) => chapter(i, `Part ${i + 1} - rbw`)));
  await press('Select all');
  await press('From start');
  const times: number[] = [];
  const text = 'Chapter';
  for (let n = 1; n <= text.length; n++) {
    const f = nameField(250);
    f.value = `${text.slice(0, n)}Part 250 - rbw`;
    f.setSelectionRange(n, n);
    const from = performance.now();
    f.dispatchEvent(new Event('input', { bubbles: true }));
    await tick();
    times.push(performance.now() - from);
  }
  const all = names();
  expect(all[0]).toBe('ChapterPart 1 - rbw');
  expect(all[499]).toBe('ChapterPart 500 - rbw');
  // The median: one key may meet a garbage collection.
  const median = times.sort((a, b) => a - b)[3]!;
  expect(median).toBeLessThan(100);
}, 20_000);

it('labels: the list says which chapter each control is for', async () => {
  await openView();
  const third = screen.getAllByRole('listitem')[2]!;
  expect(within(third).getByRole('checkbox', { name: 'Select chapter 3' })).toBeInTheDocument();
  expect(within(third).getByRole('textbox', { name: 'Name of chapter 3' })).toBeInTheDocument();
  expect(screen.getByRole('spinbutton', { name: 'Number from' })).toHaveValue(1);
});
