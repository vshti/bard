// @vitest-environment jsdom
/** Plan 8: explaining a sentence, from the text of a book to the answer. */
import { get, writable } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createExplain, FLASH_LITE, type Explaining, type ExplainStep } from '../../src/app/explain';
import type { OpenedBook } from '../../src/app/reading';
import { FLASH } from '../../src/core/explain/gemini';
import { NotOnDeviceError } from '../../src/core/reading/ebookFiles';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import { FakeGemini } from '../../src/dev/fakeGemini';
import { Kv } from '../fakes/kv';

const filler = (n: number, about: string): string => Array.from({ length: n }, (_, i) => `<p>They walked on and spoke of ${about}, for the ${i}th time that long day.</p>`).join('');
const PAGES: Record<string, string> = {
  'title.xhtml': '<p>A Made Up Book</p>',
  'one.xhtml': `<p>A tall man named Oskar Lund sold them a lantern.</p>${filler(40, 'boats')}`,
  'two.xhtml': `${filler(40, 'the weather')}<p>In the end Marit took the lantern home.</p>`,
  'three.xhtml': `${filler(5, 'bread')}<p>“He never forgave her for it, and you know why that was,” said Marit.</p><p>And then came the storm, with Brynja at the oars.</p>`,
  'four.xhtml': `<p>On the fourth day they met Torvald, brother of Oskar. They feared Torvald.</p>${filler(40, 'graves')}`,
  'notes.xhtml': '<p>1. A note.</p>',
};
const paths = Object.keys(PAGES);
let gone: Set<string>;
let gemini: FakeGemini;
let local: Kv;
let files: Map<string, string>;
let secret: string | null;
let clock: number;
let hasDrive: boolean;

const remote: AppDataStore = {
  get: async (name) => (files.has(name) ? { text: files.get(name)!, version: '1' } : null),
  put: async (name, text) => (files.set(name, text), { version: '1' }),
  del: async () => {},
  list: async () => [],
};
const make = (kv = local) =>
  createExplain({
    fetchFn: gemini.fetch,
    secret: { read: async () => secret, write: async (s) => void (secret = s) },
    local: kv,
    remote,
    hasDrive: () => hasDrive,
    now: () => new Date(clock++),
    sleep: async () => {},
  });
const book = (): OpenedBook =>
  ({
    book: { id: 'b', title: 'The Secret Title' },
    files: {
      text: async (path: string) => {
        if (gone.has(path)) throw new NotOnDeviceError();
        return `<html xmlns="http://www.w3.org/1999/xhtml"><body>${PAGES[path]}</body></html>`;
      },
    },
    chapters: writable({ list: paths.map((path) => ({ path, units: path === 'notes.xhtml' ? 0 : 1000 })), counted: true }),
    toc: writable(['One', 'Two', 'Three', 'Four and Torvald'].map((title, i) => ({ title, level: 0, href: '', place: { chapter: i + 1, unit: 0 } }))),
  }) as unknown as OpenedBook;
/** The unit of these words: every character is one here. */
const placeOf = (chapter: number, words: string) => ({ chapter, unit: PAGES[paths[chapter]!]!.replace(/<[^>]+>/g, '').indexOf(words) });
const FORGAVE = placeOf(3, 'forgave');
const done = async (it: Explaining): Promise<ExplainStep> => {
  await vi.waitFor(() => expect(['rest', 'failed']).toContain(get(it.step).is));
  return get(it.step);
};
const questions = () => gemini.asked.filter((a) => !a.isNotes);

beforeEach(() => {
  gone = new Set();
  gemini = new FakeGemini();
  local = new Kv();
  files = new Map();
  secret = 'my-key';
  clock = Date.parse('2026-12-30T05:00:00Z');
  hasDrive = true;
});

describe('the first question', () => {
  it('goes with notes, earlier scenes and the pages before, and with nothing that comes after', async () => {
    const it = await make().open(book(), FORGAVE, 'en');
    expect(it.sentence).toBe('“He never forgave her for it, and you know why that was,” said Marit.');
    expect(it.length).toBe(it.sentence.length);
    expect(await done(it)).toEqual({ is: 'rest' });
    const [turn] = get(it.turns);
    expect(turn).toMatchObject({ question: null, model: FLASH });
    expect(turn!.answer!.text).toContain('demo');
    expect(turn!.isThin).toBeUndefined();

    expect(gemini.asked.map((a) => [a.isNotes, a.model])).toEqual([[true, FLASH_LITE], [false, FLASH]]);
    const { sent } = questions()[0]!;
    expect(sent).toContain('All that happens in One,');
    expect(sent).toContain('All that happens in Two,');
    expect(sent).toContain(`⟦${it.sentence}⟧`);
    for (const { sent } of gemini.asked) for (const later of ['storm', 'Brynja', 'Torvald', 'Four', 'Secret Title', 'graves']) expect(sent, later).not.toContain(later);
  });

  it('is answered from what is kept the next time, also without a connection and on another device', async () => {
    await done(await make().open(book(), FORGAVE, 'en'));
    await vi.waitFor(() => expect(files.has('explain/b.json')).toBe(true));
    const count = gemini.asked.length;
    hasDrive = false;
    const again = await make().open(book(), placeOf(3, 'Marit.'), 'en');
    expect(await done(again)).toEqual({ is: 'rest' });
    expect(get(again.turns)[0]!.answer!.text).toContain('demo');
    hasDrive = true;
    const elsewhere = await make(new Kv()).open(book(), FORGAVE, 'en');
    expect(await done(elsewhere)).toEqual({ is: 'rest' });
    expect(gemini.asked).toHaveLength(count);
    expect(files.get('explain/b.json')).not.toContain('my-key');
  });

  it('the number of a footnote is no part of the sentence', async () => {
    const b = book();
    const text = b.files.text.bind(b.files);
    b.files.text = async (path) => (await text(path)).replace('that was', 'that was<sup>12</sup>');
    const it = await make().open(b, FORGAVE, 'en');
    expect(it.sentence).toBe('“He never forgave her for it, and you know why that was,” said Marit.');
    await done(it);
    expect(questions()[0]!.sent).not.toContain('was12');
  });

  it('two holds of one sentence are one question', async () => {
    const [explain, b] = [make(), book()];
    const [x, y] = await Promise.all([explain.open(b, FORGAVE, 'en'), explain.open(b, placeOf(3, 'never'), 'en')]);
    expect(x).toBe(y);
    await done(x);
    expect(questions()).toHaveLength(1);
  });
});

describe('further questions', () => {
  it('stay with the sentence, with what was said before', async () => {
    const b = book();
    const explain = make();
    const it = await explain.open(b, FORGAVE, 'en');
    await done(it);
    await it.ask('  Who is Oskar? ');
    expect(get(it.turns).map((t) => t.question)).toEqual([null, 'Who is Oskar?']);
    const { sent } = questions()[1]!;
    expect(sent).toContain('Oskar Lund'); // the scene where he came in
    expect(sent).toContain('Here it says why the sentence matters');
    expect(await explain.open(b, FORGAVE, 'en')).toBe(it);
    await it.ask('   ');
    expect(questions()).toHaveLength(2);
  });
});

describe('what the reader has not met', () => {
  const naming = () => ({ text: 'Because Torvald told him to.' });
  it('is asked for once more without it', async () => {
    gemini.answers.push(naming);
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(questions()[1]!.sent).toContain('must not mention "torvald"');
    expect(get(it.turns)[0]!.answer!.text).not.toContain('Torvald');
  });
  it('is held back when it comes again', async () => {
    gemini.answers.push(naming, naming);
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'failed', why: 'spoiler' });
    expect(JSON.stringify([get(it.turns), [...local.map.values()]])).not.toContain('Torvald');
  });
  it('counts when it comes later in the same chapter too', async () => {
    gemini.answers.push(() => ({ text: 'Brynja knows.' }));
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    expect(questions()[1]!.sent).toContain('must not mention "brynja"');
  });
  it('a name that they typed earlier stays fine', async () => {
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    await it.ask('Is it Torvald?');
    gemini.answers.push(() => ({ text: 'Yes, Torvald.' }));
    await it.ask('Are you sure?');
    expect(get(it.step)).toEqual({ is: 'rest' });
  });
  it('a name that they typed themselves is fine', async () => {
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    gemini.answers.push(() => ({ text: 'Torvald hasn’t come up yet.' }));
    await it.ask('Who is Torvald?');
    expect(get(it.turns)[1]!.answer!.text).toContain('Torvald');
  });
});

describe('one file with several chapters', () => {
  /** The third file holds two: the second begins at the storm. */
  const both = (isLoose: boolean): OpenedBook => {
    const b = book();
    const unit = isLoose ? 0 : placeOf(3, 'And then').unit;
    (b.toc as unknown as { update(f: (all: object[]) => object[]): void }).update((all) => [...all.slice(0, 3), { title: 'The Death of Oskar', level: 0, href: 'three.xhtml#b', place: { chapter: 3, unit }, ...(isLoose ? { isLoose } : {}) }, ...all.slice(3)]);
    return b;
  };
  it.each([false, true])('the title of a later one is neither sent nor shown (its place still unknown: %s)', async (isLoose) => {
    gemini.answers.push(() => ({ text: 'So it is.', how: [{ where: 'The Death of Oskar', text: 'a' }, { where: 'One', text: 'b' }] }));
    const it = await make().open(both(isLoose), FORGAVE, 'en');
    await done(it);
    expect(JSON.stringify(gemini.asked)).not.toContain('Death of Oskar');
    expect(get(it.turns)[0]!.answer!.how!.map((h) => h.where)).toEqual(['', 'One']);
  });
});

describe('parts that Google won’t have', () => {
  it('are looked for only so long, and the answer says that something is missing', async () => {
    const real = gemini.fetch;
    let refused = 0;
    const fetchFn: typeof fetch = async (url, init) => {
      if (!String(init?.body).includes('You keep notes')) return real(url, init);
      refused++;
      return Response.json({ candidates: [{ finishReason: 'SAFETY' }] });
    };
    Object.assign(gemini, { fetch: fetchFn });
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(refused).toBe(3); // both, then each
    expect(get(it.turns)[0]!.isThin).toBe(true);
    await it.ask('Why?');
    expect(refused).toBe(3);
    expect(get(it.turns)[1]!.isThin).toBe(true);
  });
});

it('what was asked on another device meanwhile shows, also when the sentence is known here', async () => {
  const [here, there] = [new Kv(), new Kv()];
  await done(await make(here).open(book(), FORGAVE, 'en'));
  await vi.waitFor(() => expect(files.has('explain/b.json')).toBe(true));
  const other = await make(there).open(book(), FORGAVE, 'en');
  await done(other);
  await other.ask('Who is Oskar?');
  await vi.waitFor(() => expect(files.get('explain/b.json')).toContain('Who is Oskar?'));
  const again = await make(here).open(book(), FORGAVE, 'en');
  await vi.waitFor(() => expect(get(again.turns)).toHaveLength(2));
});

describe('turning pages', () => {
  it('reads nothing when too many notes are missing, and makes the one that is new', async () => {
    const explain = make();
    await explain.load();
    const long = book();
    const read = vi.spyOn(long.files, 'text');
    (long.chapters as unknown as { set(v: object): void }).set({ list: Array.from({ length: 30 }, (_, i) => ({ path: i < 6 ? paths[i] : 'four.xhtml', units: 9000 })), counted: true });
    explain.readTo(long, { chapter: 20, unit: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(read).not.toHaveBeenCalled();
    explain.readTo(book(), { chapter: 2, unit: 0 });
    await vi.waitFor(() => expect(gemini.asked.map((a) => a.isNotes)).toEqual([true]));
  });
});

describe('when it fails', () => {
  it('a book that can’t be read for a moment isn’t taken for an empty one', async () => {
    const b = book();
    const text = b.files.text.bind(b.files);
    let isBroken = true;
    b.files.text = async (path) => {
      if (isBroken) throw new Error('storage');
      return text(path);
    };
    const explain = make();
    await expect(explain.open(b, FORGAVE, 'en')).rejects.toThrow(NotOnDeviceError);
    isBroken = false;
    expect(await done(await explain.open(b, FORGAVE, 'en'))).toEqual({ is: 'rest' });
    expect(gemini.asked).toHaveLength(2);
  });
  it('the larger model is used up: the smaller one answers; both: the question waits', async () => {
    gemini.usedUp.add(FLASH);
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    expect(get(it.turns)[0]!.model).toBe(FLASH_LITE);
    gemini.usedUp.add(FLASH_LITE);
    await it.ask('Why?');
    expect(get(it.step)).toEqual({ is: 'failed', why: 'used-up' });
    expect(get(it.turns)[1]).toMatchObject({ question: 'Why?', answer: null });
    // Tomorrow, after Bard was closed.
    gemini.usedUp.clear();
    clock += 24 * 3600_000;
    const later = await make().open(book(), FORGAVE, 'en');
    expect(await done(later)).toEqual({ is: 'rest' });
    expect(get(later.turns)[1]!.answer).toBeNull();
    await later.again();
    expect(get(later.turns)).toHaveLength(2);
    expect(get(later.turns)[1]!.answer!.text).toContain('Why?');
  });
  it('without notes it still answers, and says so', async () => {
    gemini.usedUp.add(FLASH_LITE);
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(get(it.turns)[0]!.isThin).toBe(true);
    expect(questions()[0]!.sent).toContain('Oskar');
  });
  it.each<[string, () => void, string]>([
    ['the key is wrong', () => (secret = 'wrong'), 'key'],
    ['the key was removed elsewhere', () => (secret = null), 'key'],
    ['no connection', () => (gemini.offline = true), 'offline'],
    ['an earlier chapter is not here', () => gone.add('one.xhtml'), 'text'],
  ])('%s', async (_, make_, why) => {
    make_();
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'failed', why });
  });
  it('a later chapter that is not here holds nothing up', async () => {
    gone.add('four.xhtml');
    gemini.answers.push(() => ({ text: 'Ask Zorro.' }));
    expect(await done(await make().open(book(), FORGAVE, 'en'))).toEqual({ is: 'rest' });
  });
  it('the text of the page itself is not here', async () => {
    gone.add('three.xhtml');
    await expect(make().open(book(), FORGAVE, 'en')).rejects.toThrow(NotOnDeviceError);
  });
  it('this device can keep nothing: it still answers', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    local.set = async () => {
      throw new Error('full');
    };
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(get(it.turns)[0]!.isThin).toBeUndefined();
    vi.restoreAllMocks();
  });
});

describe('notes while reading', () => {
  it('a chapter gets its note once it is finished, and only once', async () => {
    const explain = make();
    await explain.load();
    const b = book();
    explain.readTo(b, { chapter: 1, unit: 50 });
    explain.readTo(b, { chapter: 2, unit: 0 });
    explain.readTo(b, { chapter: 2, unit: 90 });
    await vi.waitFor(() => expect(gemini.asked).toHaveLength(1));
    expect(gemini.asked[0]).toMatchObject({ isNotes: true, model: FLASH_LITE });
    expect(gemini.asked[0]!.sent).not.toContain('weather');
    await done(await explain.open(b, FORGAVE, 'en'));
    const notes = gemini.asked.filter((a) => a.isNotes);
    expect(notes).toHaveLength(2);
    expect(notes[1]!.sent).not.toContain('Oskar');
  });
  it('none of a book that somebody only looks around in, and none without a key', async () => {
    const explain = make();
    await explain.load();
    const long = book();
    (long.chapters as ReturnType<typeof writable>).set({ list: Array.from({ length: 6 }, () => ({ path: 'one.xhtml', units: 1000 })), counted: true });
    explain.readTo(long, { chapter: 5, unit: 0 });
    secret = null;
    const without = make();
    await without.load();
    without.readTo(book(), { chapter: 2, unit: 0 });
    await new Promise((r) => setTimeout(r, 50));
    expect(gemini.asked).toEqual([]);
  });
});

describe('the key', () => {
  it('is kept when Google takes it', async () => {
    secret = null;
    const explain = make();
    await explain.load();
    expect(get(explain.hasKey)).toBe(false);
    await expect(explain.setKey('wrong-1')).rejects.toMatchObject({ why: 'key' });
    expect(secret).toBeNull();
    await explain.setKey('right');
    expect([secret, get(explain.hasKey)]).toEqual(['right', true]);
    await explain.forgetKey();
    expect([secret, get(explain.hasKey)]).toEqual([null, false]);
  });
});
