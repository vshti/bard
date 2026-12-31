// @vitest-environment jsdom
/** Plan 8: explaining a sentence, from the text of a book to the answer. */
import { get, writable } from 'svelte/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createExplain, type Explaining, type ExplainStep } from '../../src/app/explain';
import type { OpenedBook } from '../../src/app/reading';
import { HAIKU, OPUS } from '../../src/core/explain/claude';
import { FLASH, FLASH_LITE } from '../../src/core/explain/gemini';
import { NotOnDeviceError } from '../../src/core/reading/ebookFiles';
import type { AppDataStore } from '../../src/core/sync/syncEngine';
import { FakeAi } from '../../src/dev/fakeAi';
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
let ai: FakeAi;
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
    fetchFn: ai.fetch,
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
const questions = () => ai.asked.filter((a) => !a.isNotes);

beforeEach(() => {
  gone = new Set();
  ai = new FakeAi();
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

    expect(ai.asked.map((a) => [a.isNotes, a.model])).toEqual([[true, FLASH_LITE], [false, FLASH]]);
    const { sent } = questions()[0]!;
    expect(sent).toContain('All that happens in One,');
    expect(sent).toContain('All that happens in Two,');
    expect(sent).toContain(`⟦${it.sentence}⟧`);
    for (const { sent } of ai.asked) for (const later of ['storm', 'Brynja', 'Torvald', 'Four', 'Secret Title', 'graves']) expect(sent, later).not.toContain(later);
  });

  it('is answered from what is kept the next time, also without a connection and on another device', async () => {
    await done(await make().open(book(), FORGAVE, 'en'));
    await vi.waitFor(() => expect(files.has('explain/b.json')).toBe(true));
    const count = ai.asked.length;
    hasDrive = false;
    const again = await make().open(book(), placeOf(3, 'Marit.'), 'en');
    expect(await done(again)).toEqual({ is: 'rest' });
    expect(get(again.turns)[0]!.answer!.text).toContain('demo');
    hasDrive = true;
    const elsewhere = await make(new Kv()).open(book(), FORGAVE, 'en');
    expect(await done(elsewhere)).toEqual({ is: 'rest' });
    expect(ai.asked).toHaveLength(count);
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
    ai.answers.push(naming);
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(questions()[1]!.sent).toContain('must not mention "torvald"');
    expect(get(it.turns)[0]!.answer!.text).not.toContain('Torvald');
  });
  it('is held back when it comes again', async () => {
    ai.answers.push(naming, naming);
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toMatchObject({ is: 'failed', why: 'spoiler' });
    expect(JSON.stringify([get(it.turns), [...local.map.values()]])).not.toContain('Torvald');
  });
  it('counts when it comes later in the same chapter too', async () => {
    ai.answers.push(() => ({ text: 'Brynja knows.' }));
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    expect(questions()[1]!.sent).toContain('must not mention "brynja"');
  });
  it('a name that speech recognition spelt in another way is fine in an audiobook, and only there', async () => {
    const four = PAGES['four.xhtml']!;
    PAGES['four.xhtml'] = `${four}<p>So they asked Oscar, and Oscar knew.</p>`;
    try {
      ai.answers.push(() => ({ text: 'She means Oscar.' }), () => ({ text: 'She means Oscar.' }));
      const heard = await make().open({ ...book(), isHeard: true }, FORGAVE, 'en');
      expect(await done(heard)).toEqual({ is: 'rest' });
      expect(questions()).toHaveLength(1);
      for (const { sent } of ai.asked) expect(sent).toContain('written down by speech recognition');
      ai.asked.length = 0;
      await done(await make(new Kv()).open({ ...book(), book: { id: 'c' } as OpenedBook['book'] }, FORGAVE, 'en'));
      expect(questions()[1]!.sent).toContain('must not mention "oscar"');
      expect(questions()[0]!.sent).not.toContain('speech recognition');
    } finally {
      PAGES['four.xhtml'] = four;
    }
  });
  it('a name that they typed earlier stays fine', async () => {
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    await it.ask('Is it Torvald?');
    ai.answers.push(() => ({ text: 'Yes, Torvald.' }));
    await it.ask('Are you sure?');
    expect(get(it.step)).toEqual({ is: 'rest' });
  });
  it('a name that they typed themselves is fine', async () => {
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    ai.answers.push(() => ({ text: 'Torvald hasn’t come up yet.' }));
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
    ai.answers.push(() => ({ text: 'So it is.', how: [{ where: 'The Death of Oskar', text: 'a' }, { where: 'One', text: 'b' }] }));
    const it = await make().open(both(isLoose), FORGAVE, 'en');
    await done(it);
    expect(JSON.stringify(ai.asked)).not.toContain('Death of Oskar');
    expect(get(it.turns)[0]!.answer!.how!.map((h) => h.where)).toEqual(['', 'One']);
  });
});

describe('parts that Google won’t have', () => {
  it('are looked for only so long, and the answer says that something is missing', async () => {
    const real = ai.fetch;
    let refused = 0;
    const fetchFn: typeof fetch = async (url, init) => {
      if (!String(init?.body).includes('You keep notes')) return real(url, init);
      refused++;
      return Response.json({ candidates: [{ finishReason: 'SAFETY' }] });
    };
    Object.assign(ai, { fetch: fetchFn });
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
    await vi.waitFor(() => expect(ai.asked.map((a) => a.isNotes)).toEqual([true]));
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
    expect(ai.asked).toHaveLength(2);
  });
  it('the larger model is used up: the smaller one answers; both: the question waits', async () => {
    ai.usedUp.add(FLASH);
    const it = await make().open(book(), FORGAVE, 'en');
    await done(it);
    expect(get(it.turns)[0]!.model).toBe(FLASH_LITE);
    ai.usedUp.add(FLASH_LITE);
    await it.ask('Why?');
    expect(get(it.step)).toMatchObject({ is: 'failed', why: 'used-up' });
    expect(get(it.turns)[1]).toMatchObject({ question: 'Why?', answer: null });
    // Tomorrow, after Bard was closed.
    ai.usedUp.clear();
    clock += 24 * 3600_000;
    const later = await make().open(book(), FORGAVE, 'en');
    expect(await done(later)).toEqual({ is: 'rest' });
    expect(get(later.turns)[1]!.answer).toBeNull();
    await later.again();
    expect(get(later.turns)).toHaveLength(2);
    expect(get(later.turns)[1]!.answer!.text).toContain('Why?');
  });
  it('without notes it still answers, and says so', async () => {
    ai.usedUp.add(FLASH_LITE);
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(get(it.turns)[0]!.isThin).toBe(true);
    expect(questions()[0]!.sent).toContain('Oskar');
  });
  it.each<[string, () => void, string]>([
    ['the key is wrong', () => (secret = 'wrong'), 'key'],
    ['the key was removed elsewhere', () => (secret = null), 'key'],
    ['no connection', () => (ai.offline = true), 'offline'],
    ['an earlier chapter is not here', () => gone.add('one.xhtml'), 'text'],
  ])('%s', async (_, make_, why) => {
    make_();
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toMatchObject({ is: 'failed', why });
  });
  it('a later chapter that is not here holds nothing up', async () => {
    gone.add('four.xhtml');
    ai.answers.push(() => ({ text: 'Ask Zorro.' }));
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
    await vi.waitFor(() => expect(ai.asked).toHaveLength(1));
    expect(ai.asked[0]).toMatchObject({ isNotes: true, model: FLASH_LITE });
    expect(ai.asked[0]!.sent).not.toContain('weather');
    await done(await explain.open(b, FORGAVE, 'en'));
    const notes = ai.asked.filter((a) => a.isNotes);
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
    expect(ai.asked).toEqual([]);
  });
});

describe('the key', () => {
  it('is kept when Google takes it', async () => {
    secret = null;
    const explain = make();
    await explain.load();
    expect(get(explain.hasKey)).toBe(false);
    await expect(explain.setKey('gemini', 'wrong-1')).rejects.toMatchObject({ why: 'key' });
    expect(secret).toBeNull();
    await explain.setKey('gemini', 'right');
    expect([secret, get(explain.hasKey)]).toEqual(['right', true]);
    await explain.forgetKey('gemini');
    expect([secret, get(explain.hasKey)]).toEqual([null, false]);
  });
  it('two of them: the last one that was given is asked, or the one that was chosen', async () => {
    secret = 'my-gemini-key'; // as it was kept before there was Claude
    const explain = make();
    await explain.load();
    expect([get(explain.provider), get(explain.keys)]).toEqual(['gemini', { gemini: true, claude: false }]);
    await explain.use('claude'); // has no key
    expect(get(explain.provider)).toBe('gemini');
    await expect(explain.setKey('claude', 'wrong-1')).rejects.toMatchObject({ why: 'key' });
    await explain.setKey('claude', 'my-claude-key');
    expect([get(explain.provider), get(explain.keys)]).toEqual(['claude', { gemini: true, claude: true }]);
    const again = make();
    await again.load();
    expect(get(again.provider)).toBe('claude');
    await again.use('gemini');
    expect(get(again.provider)).toBe('gemini');
    await again.use('claude');
    await again.forgetKey('claude');
    expect([secret, get(again.provider), get(again.hasKey)]).toEqual(['my-gemini-key', 'gemini', true]);
  });
  it('a key is never sent to the other one', async () => {
    const explain = make();
    const fetchFn = vi.spyOn(ai, 'fetch');
    await expect(explain.setKey('gemini', 'sk-ant-made-up')).rejects.toMatchObject({ why: 'key' });
    await expect(explain.setKey('claude', 'AIzaMadeUp')).rejects.toMatchObject({ why: 'key' });
    expect(fetchFn).not.toHaveBeenCalled();
  });
  it('the sign-out forgets both', async () => {
    const explain = make();
    await explain.setKey('claude', 'my-claude-key');
    await explain.forgetKeys();
    expect([secret, get(explain.hasKey), get(explain.keys)]).toEqual([null, false, { gemini: false, claude: false }]);
  });
});

describe('keys and the sign-out', () => {
  it('a key that is still being checked isn’t kept after it', async () => {
    secret = null;
    ai.latencyMs = 20;
    const explain = make();
    const adding = explain.setKey('claude', 'my-claude-key');
    await explain.forgetKeys();
    await adding;
    expect([secret, get(explain.hasKey)]).toEqual([null, false]);
  });
});

describe('with Claude', () => {
  beforeEach(() => {
    secret = JSON.stringify({ use: 'claude', gemini: 'my-gemini-key', claude: 'my-claude-key' });
  });
  it('is asked with its own key, and gets nothing that comes after the sentence', async () => {
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(get(it.turns)[0]).toMatchObject({ model: OPUS });
    expect(ai.asked.map((a) => [a.isNotes, a.model, a.key])).toEqual([[true, HAIKU, 'my-claude-key'], [false, OPUS, 'my-claude-key']]);
    for (const { sent } of ai.asked) for (const later of ['storm', 'Brynja', 'Torvald', 'Four', 'Secret Title', 'graves']) expect(sent, later).not.toContain(later);
  });
  it('holds back what it knows of the rest of the book, too', async () => {
    const naming = () => ({ text: 'She will meet Torvald.' });
    ai.answers.push(naming, naming);
    expect(await done(await make().open(book(), FORGAVE, 'en'))).toEqual({ is: 'failed', why: 'spoiler', who: 'claude' });
  });
  it('without credit it says so, and keeps the question', async () => {
    ai.hasCredit = false;
    const it = await make().open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'failed', why: 'credit', who: 'claude' });
    ai.hasCredit = true;
    await it.again();
    expect(await done(it)).toEqual({ is: 'rest' });
  });
  it('uses the notes that Gemini made, but for those that it wouldn’t make', async () => {
    secret = 'my-gemini-key';
    await done(await make().open(book(), FORGAVE, 'en'));
    const [id] = await vi.waitFor(async () => {
      const kept = JSON.parse(files.get('explain/b.json')!);
      const ids = Object.keys(kept.notes);
      expect(ids.length).toBeGreaterThan(1);
      kept.notes[ids[0]!] = { full: '', brief: '', isBlocked: true };
      kept.talks = {};
      files.set('explain/b.json', JSON.stringify(kept));
      return ids;
    });
    expect(id).toBeTruthy();
    secret = JSON.stringify({ use: 'claude', claude: 'my-claude-key' });
    ai.asked.length = 0;
    const it = await make(new Kv()).open(book(), FORGAVE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    const notes = ai.asked.filter((a) => a.isNotes);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.sent.match(/^## Part/gm)).toHaveLength(1);
    expect(get(it.turns)[0]!.isThin).toBeUndefined();
  });
  it('a part that neither will have isn’t asked for again, also after an exchange with Drive', async () => {
    secret = 'my-gemini-key';
    await done(await make().open(book(), FORGAVE, 'en'));
    const file = await vi.waitFor(() => JSON.parse(files.get('explain/b.json')!));
    const [id] = Object.keys(file.notes);
    file.notes[id!] = { full: '', brief: '', isBlocked: true };
    file.talks = {};
    files.set('explain/b.json', JSON.stringify(file));
    secret = JSON.stringify({ use: 'claude', claude: 'my-claude-key' });
    const refuse = ai.fetch;
    const notes: string[] = [];
    Object.assign(ai, {
      fetch: (async (url, init) => {
        if (!String(init?.body).includes('"notes"')) return refuse(url, init);
        notes.push(String(init?.body));
        return Response.json({ content: [], stop_reason: 'refusal' });
      }) as typeof fetch,
    });
    const kv = new Kv();
    await done(await make(kv).open(book(), FORGAVE, 'en'));
    expect(notes).toHaveLength(1);
    await vi.waitFor(() => expect(JSON.parse(files.get('explain/b.json')!).notes[id!].by).toBe('both'));
    await done(await make(kv).open(book(), placeOf(3, 'walked'), 'en'));
    expect(notes).toHaveLength(1);
  });
});

describe('a recap', () => {
  const HERE = placeOf(3, 'And then came');
  const LATER = ['storm', 'Brynja', 'Torvald', 'Four', 'Secret Title', 'graves'];

  it('goes with the notes and the pages before the place, and with nothing from there on', async () => {
    const it = await make().recap(book(), HERE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(it).toMatchObject({ sentence: '', place: HERE });
    expect(get(it.turns)[0]!.answer).toMatchObject({ people: [{ name: 'Marit' }] });
    const [{ sent, model }] = questions() as [ReturnType<typeof questions>[number]];
    expect(model).toBe(FLASH);
    expect(sent).toContain('All that happens in One,');
    expect(sent).toContain('He never forgave her');
    expect(sent).not.toContain('⟦');
    expect(sent).not.toContain('Earlier scenes');
    for (const a of ai.asked) for (const later of LATER) expect(a.sent, later).not.toContain(later);
  });

  it('is made once for a place, also for another device', async () => {
    await done(await make().recap(book(), HERE, 'en'));
    await vi.waitFor(() => expect(files.has('explain/b.json')).toBe(true));
    const count = ai.asked.length;
    const it = await make(new Kv()).recap(book(), HERE, 'en');
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(get(it.turns)[0]!.answer!.people).toHaveLength(1);
    expect(ai.asked).toHaveLength(count);
  });

  it('a name from later on is held back, also in the list of people', async () => {
    const naming = () => ({ text: 'You were with Marit.', people: [{ name: 'Torvald', text: 'A brother.' }] });
    ai.answers.push(naming, naming);
    const it = await make().recap(book(), HERE, 'en');
    expect(await done(it)).toMatchObject({ is: 'failed', why: 'spoiler' });
    expect(questions()[1]!.sent).toContain('must not mention "torvald"');
  });

  it('leaves out nothing of a long chapter that has no note yet', async () => {
    const long = PAGES['three.xhtml']!;
    PAGES['three.xhtml'] = `<p>First of all, Marit hid the key.</p>${filler(300, 'bread')}${long}`;
    try {
      const it = await make().recap(book(), placeOf(3, 'And then came'), 'en');
      await done(it);
      expect(questions()[0]!.sent).toContain('First of all, Marit hid the key.');
      expect(questions()[0]!.sent).not.toContain('storm');
    } finally {
      PAGES['three.xhtml'] = long;
    }
  });

  it('takes further questions, with scenes for them', async () => {
    const it = await make().recap(book(), HERE, 'en');
    await done(it);
    await it.ask('Who is Oskar?');
    expect(questions()[1]!.sent).toContain('further question about the story so far');
    expect(questions()[1]!.sent).toContain('Oskar Lund');
  });

  it('at the start of a chapter, or on a picture', async () => {
    const old = PAGES['three.xhtml']!;
    PAGES['three.xhtml'] = '';
    try {
      const it = await make().recap(book(), { chapter: 3, unit: 0 }, 'en');
      expect(await done(it)).toEqual({ is: 'rest' });
      expect(questions()[0]!.sent).toContain('Marit took the lantern home');
    } finally {
      PAGES['three.xhtml'] = old;
    }
  });
});

describe('the story of an earlier book', () => {
  it('is told from notes on all of it, once, and then without its text', async () => {
    const load = vi.fn(async () => ({ ...book(), language: 'en' }));
    const it = make().story('b', load);
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(get(it.turns)[0]!.answer).toMatchObject({ text: expect.stringContaining('how the book ended'), open: expect.any(String) });
    const { sent } = questions()[0]!;
    for (const part of ['One', 'Two', 'Three', 'Four and Torvald']) expect(sent).toContain(part);
    expect(sent).toContain('## The last pages');
    expect(sent).not.toContain('A note.');
    await it.ask('Who is Torvald?');
    expect(get(it.turns)[1]!.answer!.text).toContain('Who is Torvald?');

    const count = ai.asked.length;
    const again = make().story('b', async () => Promise.reject(new NotOnDeviceError()));
    expect(await done(again)).toEqual({ is: 'rest' });
    expect(get(again.turns)).toHaveLength(2);
    expect(ai.asked).toHaveLength(count);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('uses the notes that were made while reading', async () => {
    const [explain, b] = [make(), book()];
    await done(await explain.open(b, placeOf(4, 'graves'), 'en'));
    ai.asked.length = 0;
    await done(explain.story('b', async () => b));
    expect(ai.asked.filter((a) => a.isNotes).map((a) => a.sent.match(/^## Part/gm)!.length)).toEqual([1]);
  });

  it('a name that isn’t in the book: once more without it, and then it is told', async () => {
    const strange = () => ({ text: 'In the end she sailed with Zorander to the south.' });
    ai.answers.push(strange, strange);
    const it = make().story('b', async () => book());
    expect(await done(it)).toEqual({ is: 'rest' });
    expect(questions()).toHaveLength(2);
    expect(questions()[1]!.sent).toContain('must not mention "zorander"');
  });

  it('without its text it says so, and can be asked again', async () => {
    let isHere = false;
    const it = make().story('b', async () => (isHere ? book() : Promise.reject(new NotOnDeviceError())));
    expect(await done(it)).toMatchObject({ is: 'failed', why: 'text' });
    isHere = true;
    await it.again();
    expect(get(it.turns)[0]!.answer).toBeTruthy();
  });
});
