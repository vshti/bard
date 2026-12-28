// @vitest-environment jsdom
/** Plan 4.4: words and pictures from Wikimedia, by answers as its interface gives them. */
import { describe, expect, it, vi } from 'vitest';
import { articleOf, define, type Entry } from '../../src/core/dictionary/wikimedia';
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
  it('the word that it is a form of, not a term of grammar that is a link too', async () => {
    const a = (to: string, text: string) => `<a rel="mw:WikiLink" href="/wiki/${to}">${text}</a>`;
    const html = (form: string) => `<span class="form-of-definition use-with-mention">${a('Appendix:Glossary#plural', 'plural')} of ${form}</span>`;
    const finger = { en: [group('Noun', 'A digit.')] };
    for (const form of [`<span class="form-of-definition-link"><i class="Latn mention">${a('finger#English', 'finger')}</i></span>`, `<i class="Latn mention">${a('finger#English', 'finger')}</i>`]) {
      expect((await define('fingers', 'en', answers({ fingers: { en: [group('Noun', html(form))] }, finger }))).map((e) => e.word)).toEqual(['fingers', 'finger']);
    }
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

describe('the article of Wikipedia', () => {
  const entry = (word: string, kind = 'Noun'): Entry => ({ word, language: 'English', source: '', meanings: [{ kind, texts: [{ text: 'x' }], more: 0 }] });
  // As Wikipedia gave it on 2026-12-28.
  const thumbnail = { source: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/2/27/Human_fingers_both_sides_2.jpg/500px-Human_fingers_both_sides_2.jpg?utm_source=en.wikipedia.org&utm_campaign=api&utm_content=thumbnail' };
  const page = (title: string, more: object = {}, query: object = {}) => ({ query: { ...query, pages: [{ title, thumbnail, description: 'Digit of the forelimb', extract: 'A finger is a digit.\nMore.', ...more }] } });
  const ask = (word: string, answer: object) => articleOf(word, [entry(word)], 'en', answers({ [word]: answer }));

  it('of the word that this one is a form of, whatever kind comes first', async () => {
    const f = answers({ finger: page('Finger') });
    const found = { title: 'Finger', about: 'Digit of the forelimb', text: 'A finger is a digit.', picture: thumbnail.source, page: 'https://en.wikipedia.org/wiki/Finger' };
    expect(await articleOf('fingers', [entry('fingers'), entry('finger')], 'en', f)).toEqual(found);
    expect(f).toHaveBeenCalledTimes(1);
    const both: Entry = { ...entry('finger', 'Verb'), meanings: [...entry('', 'Verb').meanings, ...entry('').meanings] };
    expect(await articleOf('finger', [both], 'en', f)).toEqual(found);
  });
  it('the held word’s own, when the other has none', async () => {
    expect(await articleOf('glasses', [entry('glasses'), entry('glass')], 'en', answers({ 'glasses': page('Glasses'), 'glass&': page('Glass', { missing: true }) }))).toMatchObject({ title: 'Glasses' });
  });
  it('under another name, but not from a part of an article', async () => {
    expect(await ask('physician', page('Doctor', {}, { redirects: [{ from: 'Physician', to: 'Doctor' }] }))).toMatchObject({ title: 'Doctor' });
    expect(await ask('bowline', page('Knots', {}, { redirects: [{ from: 'Bowline', to: 'Knots', tofragment: 'Loops' }] }))).toBeNull();
  });
  it('of a name that Wiktionary doesn’t know', async () => {
    expect(await articleOf('Reykjavik’s', [], 'en', answers({ 'Reykjavik&': page('Reykjavík'), Reykjavik: page('Reykjavík') }))).toMatchObject({ title: 'Reykjavík' });
  });
  it('of the English one when the language has none, for an English word', async () => {
    const f = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).startsWith('https://fr.') ? page('Ferry', { missing: true }) : page('Ferry'))));
    expect(await articleOf('ferry', [entry('ferry')], 'fre', f)).toMatchObject({ page: 'https://en.wikipedia.org/wiki/Ferry' });
    expect(await articleOf('ferry', [{ ...entry('ferry'), language: 'French' }], 'fr', f)).toBeNull();
  });
  it('text without a picture, and no address of others', async () => {
    expect(await ask('theory', page('Theory', { thumbnail: undefined }))).toMatchObject({ picture: null, text: 'A finger is a digit.' });
    expect(await ask('boat', page('Boat', { thumbnail: { source: 'https://upload.wikimedia.org/a.jpg' } }))).toMatchObject({ picture: 'https://upload.wikimedia.org/a.jpg' });
    expect(await ask('boat', page('Boat', { thumbnail: { source: 'https://upload.wikimedia.org.evil.example/a.jpg' } }))).toMatchObject({ picture: null });
  });
  it('a long start ends with a sentence', async () => {
    const extract = `${'One of many sentences. '.repeat(30)}`;
    const { text } = (await ask('boat', page('Boat', { extract })))!;
    expect(text.length).toBeLessThanOrEqual(420);
    expect(text).toMatch(/sentences\.$/);
    expect((await ask('boat', page('Boat', { extract: 'a < b & c <i>d</i>' })))!.text).toBe('a < b & c <i>d</i>');
  });
  it.each([
    ['a list of meanings', 'mercury', page('Mercury', { pageprops: { disambiguation: '' } })],
    ['no article', 'xqzt', page('Xqzt', { missing: true })],
    ['nothing in it', 'x', page('X', { thumbnail: undefined, extract: '' })],
    ['nothing', 'boat', {}],
  ])('none: %s', async (_, word, answer) => expect(await ask(word, answer)).toBeNull());
  it('none for a word that names no thing, and nothing is asked', async () => {
    const f = answers({});
    expect(await articleOf('went', [entry('went', 'Verb')], 'en', f)).toBeNull();
    expect(f).not.toHaveBeenCalled();
  });
});
