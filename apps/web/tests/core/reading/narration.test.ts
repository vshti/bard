// @vitest-environment jsdom
/** Plan 4.3 Task 1: the table of sentences, on whole books. */
import { describe, expect, it } from 'vitest';
import { countChapters } from '../../../src/core/reading/bookText';
import { NotOnDeviceError, openEbookFiles, type EbookFiles } from '../../../src/core/reading/ebookFiles';
import { buildNarration, Narration, type NarrationInput } from '../../../src/core/reading/narration';
import { isHeard, spansOf, UNIT_MS } from '../../../src/core/reading/units';
import { makeEpub, smilOf, type EpubChapter } from '../../../src/dev/makeEpub';
import { Kv } from '../../fakes/kv';

const never = new AbortController().signal;
let local: Kv;
async function filesOf(chapters: EpubChapter[], sounds: string[]): Promise<EbookFiles> {
  const data = await makeEpub({ title: 'T', narrationMs: 1000, chapters, files: Object.fromEntries(sounds.map((s, i) => [s, new Uint8Array(100 + i)])) });
  local = new Kv();
  return openEbookFiles({ local, reader: async () => ({ size: data.length, read: async (at, n) => data.slice(at, at + n) }) }, { id: 'b', key: 'k' });
}
async function input(chapters: EpubChapter[], sounds = ['a.mp3']): Promise<NarrationInput> {
  const files = await filesOf(chapters, sounds);
  const named = chapters.map((c, i) => ({ ...c, path: `OEBPS/${c.path ?? `ch${i + 1}.xhtml`}` }));
  const counted = await countChapters(files, named, never);
  return {
    files,
    chapters: counted,
    smils: named.filter((c) => c.smil !== undefined).map((c) => `${c.path}.smil`),
    toc: named.map((c, chapter) => ({ title: c.title, place: { chapter, unit: 0 } })),
    signal: never,
  };
}
const make = async (chapters: EpubChapter[], sounds?: string[]): Promise<Narration> => new Narration('E', (await buildNarration(await input(chapters, sounds)))!);
const p = (...sentences: string[]): string => `<p>${sentences.map((s) => s.replace(/^(\w+):/, '<span id="$1">') + '</span>').join(' ')}</p>`;
/** The words of a sentence, by its place. */
const chapter = (body: string, clips: Array<[string, number, number?]>, more: Partial<EpubChapter> = {}, audio = 'a.mp3'): EpubChapter => {
  const path = more.path ?? 'ch1.xhtml';
  return { title: path, path, body, smil: smilOf(path, audio, clips), ...more };
};
const spans = (n: Narration): number[][] => Array.from({ length: n.count }, (_, i) => n.sentence(i)!).map((s) => [s.place.chapter, s.place.unit, s.units, s.beginMs, s.endMs]);

describe('sentences', () => {
  it('as the book has them', async () => {
    const n = await make([chapter(p('s1:One.', 's2:Two two.') + p('s3:Three.'), [['s1', 0, 1], ['s2', 1, 2.5], ['s3', 3, 4]])]);
    expect(spans(n)).toEqual([[0, 0, 4, 0, 1000], [0, 5, 8, 1000, 2500], [0, 13, 6, 3000, 4000]]);
  });

  it('put together from words, not past Mr. or a paragraph, nor over 600 characters', async () => {
    const words = 'Mr. Reed sat. “Go!” he said'.split(' ');
    const body = `<p>${words.map((w, i) => `<span id="w${i}">${w}</span>`).join(' ')}</p><p><span id="n">next</span></p>`;
    const n = await make([chapter(body, [...words.map((_, i): [string, number, number] => [`w${i}`, i, i + 1]), ['n', 7, 8]])]);
    expect(spans(n).map(([, unit, units]) => [unit, units])).toEqual([[0, 13], [14, 5], [20, 7], [27, 4]]);
    const long = Array.from({ length: 300 }, (_, i) => `<i id="l${i}">word</i>`).join(' ');
    const many = await make([chapter(`<p>${long}</p>`, Array.from({ length: 300 }, (_, i): [string, number, number] => [`l${i}`, i, i + 1]))]);
    expect(many.count).toBe(3);
  });

  it('a whole paragraph is one, and one element spoken in two pieces too', async () => {
    const n = await make([chapter('<p id="a">One. Two. Three</p><p id="b">Four.</p>', [['a', 0, 2], ['a', 2, 4], ['b', 4, 5]])]);
    expect(spans(n).map((s) => s.slice(1))).toEqual([[0, 15, 0, 4000], [15, 5, 4000, 5000]]);
  });

  it('a picture that is spoken of takes its place', async () => {
    const n = await make([chapter('<p>ab</p><img id="i" alt=""/><p id="s">cd</p>', [['i', 0, 1], ['s', 1, 2]])]);
    expect(spans(n).map((s) => s.slice(1, 3))).toEqual([[2, 1000], [1002, 2]]);
  });
});

describe('a file that is wrong', () => {
  it('missing sound, missing words, times that go back: the rest plays', async () => {
    const body = p('s1:One.', 's2:Two.', 's3:Three.', 's4:Four.', 's5:Five.');
    const c = chapter(body, []);
    c.smil = smilOf('ch1.xhtml', 'a.mp3', [['s1', 0, 1], ['none', 1, 2], ['s2', 500, 501], ['s3', 2, 9], ['s4', 3, 4], ['s1', 1, 2]]) + smilOf('ch1.xhtml', 'gone.mp3', [['s5', 0, 1]]) + smilOf('other.xhtml', 'a.mp3', [['s5', 9, 10]]);
    const n = await make([c]);
    // The third one stops where the fourth begins.
    expect(spans(n).map((s) => s.slice(3))).toEqual([[0, 1000], [2000, 3000], [3000, 4000]]);
  });

  it('no end: until the next words, or a second', async () => {
    const n = await make([chapter(p('s1:One.', 's2:Two.'), [['s1', 0], ['s2', 5]])]);
    expect(spans(n).map((s) => s.slice(3))).toEqual([[0, 5000], [5000, 6000]]);
  });

  it('nothing that can be played is no narration; no connection is said', async () => {
    expect(await buildNarration(await input([chapter('<p id="s">x</p>', [['s', 0, 1]], {}, 'gone.mp3')]))).toBeNull();
    expect(await buildNarration(await input([chapter('<p id="s">x</p>', [])]))).toBeNull();
    const given = await input([chapter('<p id="s">x</p>', [['s', 0, 1]])]);
    given.files.text = async () => { throw new NotOnDeviceError(); };
    await expect(buildNarration(given)).rejects.toBeInstanceOf(NotOnDeviceError);
  });
});

describe('the sound as files, and the contents', () => {
  it('one file for three chapters, two for one', async () => {
    const one = p('s1:One.');
    const n = await make([
      chapter(one, [['s1', 0, 5]]), chapter(one, [['s1', 5, 10]], { path: 'ch2.xhtml' }), chapter(one, [['s1', 10, 15]], { path: 'ch3.xhtml' }),
      { ...chapter(p('s1:One.', 's2:Two.'), [], { path: 'sub/ch4.xhtml' }), smil: smilOf('ch4.xhtml', '../b%20b.mp3', [['s1', 1, 4]]) + smilOf('ch4.xhtml', '../c.mp3', [['s2', 0, 2]]) },
    ], ['a.mp3', 'b b.mp3', 'c.mp3']);
    expect(n.parts.parts).toEqual([{ fileId: 'E!OEBPS/a.mp3', durationMs: 15_000 }, { fileId: 'E!OEBPS/b b.mp3', durationMs: 4000 }, { fileId: 'E!OEBPS/c.mp3', durationMs: 2000 }]);
    expect(n.chapters.map((c) => c.startMs)).toEqual([0, 5000, 10_000, 16_000]);
    expect(n.table.audio.map((a) => a.size)).toEqual([100, 101, 102]);
    expect(n.at(0, 7000)!.place).toEqual({ chapter: 1, unit: 0 });
    expect(n.at(1, 0)!.beginMs).toBe(1000);
    expect(n.at(9, 0)).toBeNull();
  });

  it('chapters that nobody reads aloud are not among them', async () => {
    const n = await make([
      { title: 'Foreword', path: 'f.xhtml', body: '<p>Not spoken.</p>' },
      chapter('<p>quiet</p>' + p('s1:One.'), [['s1', 1, 5]], { path: 'one.xhtml', title: 'One' }),
      { title: 'Notes', path: 'n.xhtml', body: '<p>Quiet.</p>' },
    ]);
    expect(n.chapters).toEqual([{ title: 'One', startMs: 0 }]);
    const foreword = { partFileId: 'E!OEBPS/f.xhtml', partOffsetMs: 3 * UNIT_MS, bookPositionMs: 180 };
    expect(n.toAudio(foreword)).toEqual({ partFileId: 'E!OEBPS/a.mp3', partOffsetMs: 1000, bookPositionMs: 11 * UNIT_MS + 5 * UNIT_MS });
    expect(n.toText(foreword)).toBe(foreword);
    // The page of the notes: nothing more is spoken.
    expect(n.startingOn({ chapter: 2, unit: 0 }, { chapter: 2, unit: 6 })).toBeNull();
    expect(n.startingOn({ chapter: 0, unit: 0 }, { chapter: 0, unit: 11 })!.index).toBe(0);
  });
});

describe('from one to the other', () => {
  it('and back is the same sentence', async () => {
    const list = Array.from({ length: 40 }, (_, i) => `s${i}:Sentence number ${i}.`);
    const clips = list.map((_, i): [string, number, number] => [`s${i}`, i * 2, i * 2 + 1.5]);
    const n = await make([chapter(p(...list.slice(0, 25)), clips.slice(0, 25)), chapter(p(...list.slice(25)), clips.slice(25), { path: 'ch2.xhtml' })]);
    for (let i = 0; i < n.count; i++) {
      const s = n.sentence(i)!;
      const heard = n.placeAt(s.file, s.beginMs + 700);
      expect(isHeard(heard)).toBe(true);
      const read = n.toText(heard);
      expect(isHeard(read)).toBe(false);
      expect(n.toAudio(read)).toEqual(n.placeOf(s));
      expect(n.at(s.file, s.endMs + 100)!.index).toBe(i);
    }
    const s = n.sentence(3)!;
    const [from, end] = [{ chapter: 0, unit: s.place.unit + 3 }, { chapter: 0, unit: s.place.unit + 100 }];
    expect(n.startingOn(from, end)!.index).toBe(4);
    expect(n.startingOn(from, { chapter: 0, unit: from.unit + 5 })!.index).toBe(3);
    expect(n.toAudio({ partFileId: 'E!OEBPS/ch1.xhtml', partOffsetMs: from.unit * UNIT_MS, bookPositionMs: 0 })).toEqual(n.placeOf(n.sentence(4)!));
    const other = { partFileId: 'X!y.mp3', partOffsetMs: 1, bookPositionMs: 1 };
    expect(n.toText(other)).toBe(other);
  });
});

it('20,000 pieces take under a second to put in order', async () => {
  const body = Array.from({ length: 2000 }, (_, i) => `<p>${Array.from({ length: 10 }, (_, k) => `<span id="w${i}-${k}">word</span>`).join(' ')}</p>`).join('');
  const given = await input([chapter(body, Array.from({ length: 20_000 }, (_, i): [string, number, number] => [`w${Math.floor(i / 10)}-${i % 10}`, i, i + 1]))]);
  const doc = new DOMParser().parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml"><body>${body}</body></html>`, 'application/xhtml+xml');
  const ids = new Set(Array.from(doc.querySelectorAll('[id]'), (e) => e.id));
  const start = performance.now();
  expect(spansOf(doc.body, ids).size).toBe(20_000);
  const took = performance.now() - start;
  expect(took).toBeLessThan(1000);
  expect((await buildNarration(given))!.begin).toHaveLength(2000);
}, 30_000);

it('is kept with the book, and goes with it', async () => {
  const given = await input([chapter(p('s1:One.'), [['s1', 0, 5]])]);
  const table = (await buildNarration(given))!;
  expect(await given.files.narration()).toBeUndefined();
  await given.files.rememberNarration(table);
  const plain = (t: unknown): string => JSON.stringify(t);
  expect(plain(await given.files.narration())).toBe(plain(table));
  const { dropEbook } = await import('../../../src/core/reading/ebookFiles');
  await dropEbook(local, 'b');
  expect(await local.keys('ebook/b/')).toEqual([]);
});
