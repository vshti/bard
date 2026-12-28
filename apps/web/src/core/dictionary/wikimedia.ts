/**
 * Plan 4.4: what a word means, from Wiktionary, and the picture of its article, from Wikipedia. Only this one word is
 * sent. Anyone can have written the answers: they are read as text, and a picture's address only when it is Wikimedia's.
 */
import { limited, request } from '../covers/ask';
import { bodyOf, linesOf, plainText } from './plain';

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

/** `en-GB` is `en`; anything that is no language is English. */
export const languageOf = (tag: string | undefined): string => /^([a-z]{2,3})(?:[-_]|$)/i.exec(tag ?? '')?.[1]!.toLowerCase() ?? 'en';

interface Read extends Entry {
  /** The word that this one is a form of. */
  base: string | null;
}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** "plural of harbour": the word it speaks of. */
function baseIn(html: string): string | null {
  const body = bodyOf(html);
  const link = body.querySelector('.form-of-definition-link a, .form-of-definition a, .mention a') ?? (/\bof\b/.test(body.textContent) ? [...body.querySelectorAll('a')].at(-1) : null);
  if (!link || !/^(?:[\w\s,/()-]*)\b(?:plural|singular|past|present|participle|tense|form|spelling|comparative|superlative|gerund|inflection|possessive|genitive|dative|accusative)\b[^.;:]*\bof\b/i.test(linesOf(body))) return null;
  return linesOf(link) || null;
}

function readEntry(json: unknown, word: string, language: string): Read | null {
  const all = record(json);
  const groups = [language, 'en', ...Object.keys(all)].map((key) => (Object.hasOwn(all, key) ? list(all[key]) : [])).find((g) => g.length > 0);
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

/** As it stands in the book, then without the capital of a sentence's start. */
const spellings = (word: string, tag: string): string[] => [...new Set([word, word.toLocaleLowerCase(tag)])];

/**
 * The word's entry, and that of the word it is a form of. Empty: Wiktionary has none. Rejects without an answer.
 */
export function define(word: string, tag: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<Entry[]> {
  const language = languageOf(tag);
  return limited(ASK_MS, signal, async (ends) => {
    const find = async (w: string): Promise<Read | null> =>
      readEntry(await ask(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(w)}`, fetchFn, ends), w, language);
    for (const w of spellings(word, language)) {
      const found = await find(w);
      if (!found) continue;
      const base = found.base ? await find(found.base).catch(() => null) : null;
      return [found, ...(base ? [base] : [])].map(({ base: _, ...entry }) => entry);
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
  const language = languageOf(tag);
  return limited(ASK_MS, signal, async (ends) => {
    const words = new URLSearchParams({
      action: 'query', format: 'json', formatversion: '2', origin: '*', redirects: '1', prop: 'pageimages|pageprops', ppprop: 'disambiguation', piprop: 'thumbnail', pithumbsize: String(PICTURE_PX), titles: entry.word,
    });
    const site = `https://${language}.wikipedia.org`;
    const page = record(list(record(record(await ask(`${site}/w/api.php?${words}`, fetchFn, ends)).query).pages)[0]);
    const { title, missing, pageprops, thumbnail } = page;
    if (missing || typeof title !== 'string' || 'disambiguation' in record(pageprops)) return null;
    if (!isSpelling(plainName(title), plainName(entry.word))) return null;
    const { source } = record(thumbnail);
    if (typeof source !== 'string' || !source.startsWith('https://upload.wikimedia.org/')) return null;
    return { url: source, title: plainText(title), page: `${site}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` };
  });
}
