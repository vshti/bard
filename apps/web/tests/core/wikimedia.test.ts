// @vitest-environment jsdom
/** Plan 4.4: words and pictures from Wikimedia, by answers as its interface gives them. */
import { describe, expect, it, vi } from 'vitest';
import { define, pictureOf, type Entry } from '../../src/core/dictionary/wikimedia';
import { languageOf } from '../../src/core/dictionary/words';

const answers = (pages: Record<string, unknown>) =>
  vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    const key = Object.keys(pages).find((k) => url.endsWith(k) || url.includes(`titles=${k}`));
    return key ? new Response(JSON.stringify(pages[key])) : new Response('{"title":"Not found."}', { status: 404 });
  });
const group = (partOfSpeech: string, ...definitions: Array<string | { definition: string; examples?: string[] }>) => ({
  partOfSpeech, language: 'English', definitions: definitions.map((d) => (typeof d === 'string' ? { definition: d } : d)),
});
const harbour = { en: [group('Noun', { definition: 'A <a rel="mw:WikiLink" href="/wiki/sheltered">sheltered</a> expanse of water.', examples: ['<i>The <b>harbour</b> was still.</i>'] }, 'Any place of shelter.'), group('Verb', 'To provide a harbour or safe place for.')] };

describe('Wiktionary', () => {
  it('a word with its kinds, texts and an example', async () => {
    const f = answers({ harbour });
    expect(await define('harbour', 'en-GB', f)).toEqual([{
      word: 'harbour', language: 'English', source: 'Wiktionary', url: 'https://en.wiktionary.org/wiki/harbour',
      meanings: [
        { kind: 'Noun', more: 0, texts: [{ text: 'A sheltered expanse of water.', example: 'The harbour was still.' }, { text: 'Any place of shelter.' }] },
        { kind: 'Verb', more: 0, texts: [{ text: 'To provide a harbour or safe place for.' }] },
      ],
    }]);
    const [url, init] = f.mock.calls[0]!;
    expect(String(url)).toBe('https://en.wiktionary.org/api/rest_v1/page/definition/harbour');
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    expect(init!.headers).toBeUndefined();
  });
  it('a form also shows the word it comes from', async () => {
    const harbours = { en: [group('Noun', '<span class="form-of-definition use-with-mention">plural of <span class="form-of-definition-link"><i class="Latn mention"><a href="/wiki/harbour#English">harbour</a></i></span></span>')] };
    expect((await define('harbours', 'en', answers({ harbours, harbour }))).map((e) => e.word)).toEqual(['harbours', 'harbour']);
    // Its base can't be had: the form alone.
    expect((await define('harbours', 'en', answers({ harbours }))).map((e) => e.word)).toEqual(['harbours']);
  });
  it('"a kind of boat" is not a form of boat', async () => {
    const f = answers({ ketch: { en: [group('Noun', 'A kind of <a href="/wiki/boat">boat</a>.')] } });
    expect(await define('ketch', 'en', f)).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("a sentence's first word without its capital; none at all", async () => {
    expect((await define('Harbour', 'en', answers({ harbour }))).map((e) => e.word)).toEqual(['harbour']);
    expect(await define('xqzt', 'en', answers({}))).toEqual([]);
  });
  it.each([['captain’s', 'en', 'captain'], ['dogs’', 'en', 'dogs'], ['don’t', 'eng', "don't"], ['l’homme', 'fr', 'homme'], ['Dell’acqua', 'it', 'acqua']])(
    '%s in %s is found as %s', async (word, language, as) => {
      expect((await define(word, language, answers({ [`/${encodeURIComponent(as)}`]: harbour }))).map((e) => e.word)).toEqual([as]);
    });
  it("a capital at a sentence's start: no other language, and both when both are words", async () => {
    const child = { de: [{ ...group('Noun', 'child'), language: 'German' }] };
    const kind = { en: [group('Noun', 'A type.')] };
    expect((await define('Kind', 'en', answers({ Kind: child, kind }))).map((e) => e.word)).toEqual(['kind']);
    expect((await define('Kind', 'en', answers({ Kind: child })))[0]).toMatchObject({ language: 'German' });
    expect((await define('Will', 'en', answers({ Will: kind, will: kind }))).map((e) => e.word)).toEqual(['Will', 'will']);
    expect((await define('Kind', 'de', answers({ Kind: child, kind }))).map((e) => e.word)).toEqual(['Kind']);
  });
  it('a text that only sounds like a form names no other word', async () => {
    const karaoke = { en: [group('Noun', 'A form of <a href="/wiki/entertainment">entertainment</a> popular in clubs, singing along to <a href="/wiki/song">songs</a>')] };
    expect(await define('karaoke', 'en', answers({ karaoke, songs: harbour }))).toHaveLength(1);
    const gone = { en: [group('Verb', 'past participle of <a href="/wiki/go">go</a>')] };
    expect((await define('gone', 'en', answers({ gone, go: harbour }))).map((e) => e.word)).toEqual(['gone', 'go']);
  });
  it.each(['deep-sea', "ship's", 'salt & pepper', 'a, b', 'x (y'])('a last link with odd signs: %s', async (link) => {
    const x = { en: [group('Noun', `A thing of the <a href="/wiki/x">${link.replace('&', '&amp;')}</a>.`)] };
    expect(await define('x', 'en', answers({ x }))).toHaveLength(1);
  });
  it('one spelling without an answer takes nothing from the other', async () => {
    const f = vi.fn(async (input: RequestInfo | URL) => (String(input).endsWith('/Will') ? new Response(JSON.stringify(harbour)) : new Response('', { status: 503 })));
    expect((await define('Will', 'en', f)).map((e) => e.word)).toEqual(['Will']);
    await expect(define('Would', 'en', f)).rejects.toThrow('503');
  });
  it("the book's language comes first", async () => {
    const both = { en: [group('Noun', 'A present.')], de: [{ ...group('Noun', 'poison'), language: 'German' }] };
    expect((await define('Gift', 'de', answers({ Gift: both })))[0]).toMatchObject({ language: 'German' });
    expect((await define('Gift', 'fr', answers({ Gift: both })))[0]!.meanings[0]!.texts[0]!.text).toBe('A present.');
    expect((await define('Gift', '', answers({ Gift: { other: both.de } })))[0]).toMatchObject({ language: 'German' });
  });
  it('marks never get through, and long ones are cut', async () => {
    const f = answers({ x: { en: [group('Noun', '<style>.a{}</style><script>alert(1)</script>a <img src=x onerror=alert(1)>b', '', ...Array.from({ length: 6 }, (_, i) => `t${i} ${'w'.repeat(900)}`))] } });
    const [entry] = await define('x', 'en', f);
    expect(entry!.meanings[0]!.texts[0]!.text).toBe('a b');
    expect(entry!.meanings[0]!.texts).toHaveLength(4);
    expect(entry!.meanings[0]!.more).toBe(3);
    expect(entry!.meanings[0]!.texts[1]!.text.length).toBeLessThan(610);
  });
  it('odd answers: nothing, and no error; no answer rejects', async () => {
    for (const odd of [[], 'x', null, { en: 'x' }, { en: [null, { definitions: [null, { definition: 3 }] }] }, { __proto__: 1 }]) {
      expect(await define('x', 'en', answers({ x: odd }))).toEqual([]);
    }
    await expect(define('x', 'en', vi.fn(async () => new Response('', { status: 429 })))).rejects.toThrow('429');
    await expect(define('x', 'en', vi.fn(async () => new Response('<html>')))).rejects.toThrow();
    const stop = new AbortController();
    stop.abort();
    await expect(define('x', 'en', answers({}), stop.signal)).rejects.toThrow();
  });
  it('a language of a book', () => {
    expect(['en-GB', 'DE', 'nds_NL', 'eng', 'en_US', 'ger', 'und', '', undefined, 'x-klingon', 'evil.example/'].map(languageOf)).toEqual(['en', 'de', 'nds', 'en', 'en', 'de', 'en', 'en', 'en', 'en', 'en']);
  });
});

describe('the picture of Wikipedia', () => {
  const entry = (word: string, kind = 'Noun'): Entry => ({ word, language: 'English', source: '', meanings: [{ kind, texts: [{ text: 'x' }], more: 0 }] });
  const page = (title: string, more: object = { thumbnail: { source: 'https://upload.wikimedia.org/a.jpg' } }) => ({ query: { pages: [{ title, ...more }] } });
  const ask = (word: string, answer: object, kind?: string) => pictureOf([entry('forms'), entry(word, kind)], 'en', answers({ [word]: answer }));
  it('of the English one when the language has none, and none when two words are meant', async () => {
    const f = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).startsWith('https://fr.') ? page('Ferry', { missing: true }) : page('Ferry'))));
    expect(await pictureOf([entry('Ferry')], 'fre', f)).toMatchObject({ page: 'https://en.wikipedia.org/wiki/Ferry' });
    expect(f).toHaveBeenCalledTimes(2);
    expect(await pictureOf([{ ...entry('Ferry'), language: 'French' }], 'fr', f)).toBeNull();
    expect(await pictureOf([entry('Turkey'), entry('turkey')], 'en', answers({ turkey: page('Turkey') }))).toBeNull();
  });
  it('of the article with just this name, also in another spelling', async () => {
    expect(await ask('lighthouse', page('Lighthouse'))).toEqual({ url: 'https://upload.wikimedia.org/a.jpg', title: 'Lighthouse', page: 'https://en.wikipedia.org/wiki/Lighthouse' });
    expect(await ask('harbour', page('Harbor'))).toMatchObject({ title: 'Harbor' });
  });
  it.each([
    ['another article', 'physician', page('Doctor of Medicine')],
    ['a short word one letter off', 'cat', page('Car')],
    ['a list of meanings', 'mercury', page('Mercury', { pageprops: { disambiguation: '' }, thumbnail: { source: 'https://upload.wikimedia.org/a.jpg' } })],
    ['no picture', 'theory', page('Theory', {})],
    ['no article', 'xqzt', page('Xqzt', { missing: true })],
    ['an address of others', 'boat', page('Boat', { thumbnail: { source: 'https://upload.wikimedia.org.evil.example/a.jpg' } })],
    ['nothing', 'boat', {}],
  ])('none: %s', async (_, word, answer) => expect(await ask(word, answer)).toBeNull());
  it('none for a verb, and nothing is asked', async () => {
    const f = answers({});
    expect(await pictureOf([entry('run', 'Verb')], 'en', f)).toBeNull();
    expect(await pictureOf([], 'en', f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});
