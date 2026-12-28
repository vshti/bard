/**
 * Plan 4.4: what a word means, from Wiktionary, and the picture of its article, from Wikipedia. Only this one word is
 * sent. Anyone can have written the answers: they are read as text, and a picture's address only when it is Wikimedia's.
 */
import { limited, request } from '../covers/ask';
import { bodyOf, linesOf, plainText } from './plain';
import { core, languageOf, straight } from './words';

export interface Meaning {
  /** Noun, verb …; empty when it isn't said. */
  kind: string;
  texts: Array<{ text: string; example?: string }>;
  /** So many more are not shown. */
  more: number;
}
export interface Entry {
  word: string;
  /** In words: English. Empty for a dictionary that doesn't say. */
  language: string;
  meanings: Meaning[];
  source: string;
  url?: string;
}
export interface Picture {
  url: string;
  title: string;
  /** The article. */
  page: string;
}

const ASK_MS = 10_000;
const MOST_KINDS = 4;
const MOST_TEXTS = 4;
const LONGEST = 600;
const short = (text: string): string => (text.length > LONGEST ? `${text.slice(0, LONGEST).trimEnd()}…` : text);

interface Read extends Entry {
  /** The word that this one is a form of. */
  base: string | null;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** "plural of harbour": the word it speaks of. */
function baseIn(html: string): string | null {
  const body = bodyOf(html);
  const said = body.querySelector('.form-of-definition-link a, .form-of-definition a');
  if (said) return linesOf(said) || null;
  const link = [...body.querySelectorAll('a')].at(-1);
  // "A form of entertainment popular in clubs" is a text like others: it goes on, or begins with an article.
  if (!link || !linesOf(body).replace(/\.$/, '').endsWith(` of ${linesOf(link)}`) || !/^(?!(?:an?|the)\b)(?:[\w\s,/()-]*)\b(?:plural|singular|past|present|participle|tense|form|spelling|comparative|superlative|gerund|inflection|possessive|genitive|dative|accusative)\b[^.;:]*\bof\b/i.test(linesOf(body))) return null;
  return linesOf(link) || null;
}

/** Null as the language: whichever there is. */
function readEntry(json: unknown, word: string, language: string | null): Read | null {
  const all = record(json);
  const groups = (language === null ? Object.keys(all) : [language]).map((key) => (Object.hasOwn(all, key) ? list(all[key]) : [])).find((g) => g.length > 0);
  if (!groups) return null;
  let base: string | null = null;
  const meanings: Meaning[] = [];
  for (const group of groups.map(record)) {
    const texts: Meaning['texts'] = [];
    let more = 0;
    for (const one of list(group.definitions).map(record)) {
      if (typeof one.definition !== 'string') continue;
      const text = plainText(one.definition).replace(/\n/g, ' ');
      if (!text) continue;
      if (texts.length === MOST_TEXTS || meanings.length === MOST_KINDS) {
        more++;
        continue;
      }
      if (!meanings.length && !texts.length) base = baseIn(one.definition);
      const first = [...list(one.parsedExamples).map((e) => record(e).example), ...list(one.examples)].find((e) => typeof e === 'string');
      const example = typeof first === 'string' ? plainText(first).replace(/\n/g, ' ') : '';
      texts.push({ text: short(text), ...(example ? { example: short(example) } : {}) });
    }
    if (texts.length) meanings.push({ kind: typeof group.partOfSpeech === 'string' ? plainText(group.partOfSpeech) : '', texts, more });
    else if (more && meanings.length) meanings.at(-1)!.more += more;
  }
  if (!meanings.length) return null;
  const said = record(groups[0]).language;
  return { word, language: typeof said === 'string' ? plainText(said) : '', meanings, source: 'Wiktionary', url: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}`, base: base === word ? null : base };
}

async function ask(url: string, fetchFn: typeof fetch, signal: AbortSignal): Promise<unknown> {
  const res = await fetchFn(url, request(signal));
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Wikimedia answered ${res.status}`);
  return res.json();
}

/**
 * The word's entry, and that of the word it is a form of. Of a word with a capital also the one without: it can be the
 * first of its sentence. Empty: Wiktionary has none. Rejects without an answer.
 */
export function define(word: string, tag: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<Entry[]> {
  const language = languageOf(tag);
  return limited(ASK_MS, signal, async (ends) => {
    const answers = new Map<string, Promise<unknown>>();
    const answer = (w: string): Promise<unknown> => {
      const asked = answers.get(w) ?? ask(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`, fetchFn, ends);
      answers.set(w, asked);
      return asked;
    };
    const both = (w: string): string[] => [...new Set([w, w.toLocaleLowerCase(language)])];
    const less = core(word, language);
    const spellings = [both(straight(word)), ...(less ? [both(less)] : [])];
    // Any other language only when neither the book's nor English has it in any spelling: Kind, first in its sentence, is no child.
    for (const wanted of new Set([language, 'en', null])) {
      for (const some of spellings) {
        const found: Read[] = [];
        let missed: unknown;
        for (const w of some) {
          const read = await answer(w).then((a) => readEntry(a, w, wanted), (err: unknown) => void (missed = err));
          if (read) found.push(read);
        }
        if (!found.length && missed) throw missed;
        if (!found.length) continue;
        const base = found.at(-1)!.base;
        const from = base && !some.includes(base) ? readEntry(await answer(base).catch(() => null), base, wanted) : null;
        return [...found, ...(from ? [from] : [])].map(({ base: _, ...entry }) => entry);
      }
    }
    return [];
  });
}

const PICTURE_PX = 500;
const plainName = (title: string): string => title.normalize('NFC').toLocaleLowerCase().replace(/[_\s]+/g, ' ').trim();
/** Harbour and harbor: one letter more, less or another, in a word that isn't short. */
function isSpelling(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let from = 0;
  while (from < a.length && a[from] === b[from]) from++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - from && a.at(-1 - end) === b.at(-1 - end)) end++;
  return Math.max(a.length, b.length) - from - end <= 1;
}

/** Null: no article is just this word, it lists meanings, or it has no picture. Never one that is only near. */
export function pictureOf(entries: Entry[], tag: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<Picture | null> {
  const entry = entries.at(-1); // the base form
  if (!entry || !/^(proper )?noun$/i.test(entry.meanings[0]?.kind ?? '')) return Promise.resolve(null);
  // Turkey and turkey: which of the two is meant would be a guess.
  if (entries.some((e) => e !== entry && plainName(e.word) === plainName(entry.word))) return Promise.resolve(null);
  const language = languageOf(tag);
  return limited(ASK_MS, signal, async (ends) => {
    const words = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', origin: '*', redirects: '1', prop: 'pageimages|pageprops', ppprop: 'disambiguation', piprop: 'thumbnail', pithumbsize: String(PICTURE_PX), titles: entry.word,
    });
    const pageAt = async (from: string): Promise<Record<string, unknown>> =>
      record(list(record(record(await ask(`${from}/w/api.php?${words}`, fetchFn, ends)).query).pages)[0]);
    let site = `https://${language}.wikipedia.org`;
    let page = await pageAt(site);
    // Only of an English word: another language's can mean something else there.
    if (page.missing && language !== 'en' && entry.language === 'English') page = await pageAt((site = 'https://en.wikipedia.org'));
    const { title, missing, pageprops, thumbnail } = page;
    if (missing || typeof title !== 'string' || 'disambiguation' in record(pageprops)) return null;
    if (!isSpelling(plainName(title), plainName(entry.word))) return null;
    const { source } = record(thumbnail);
    if (typeof source !== 'string' || !source.startsWith('https://upload.wikimedia.org/')) return null;
    return { url: source, title: plainText(title), page: `${site}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` };
  });
}
