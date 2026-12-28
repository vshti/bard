/**
 * Plan 4.4: what a word means, from Wiktionary, and the start of its article with the picture, from Wikipedia. Only this one word is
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
export interface Article {
  title: string;
  /** In a few words; may be empty. */
  about: string;
  /** Its first sentences; may be empty. */
  text: string;
  /** Its address at Wikimedia. */
  picture: string | null;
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
  // "plural of finger": plural, too, is a link, to the glossary.
  const said = body.querySelector('.form-of-definition-link a') ?? [...body.querySelectorAll('.form-of-definition a:not([href*="Appendix:"])')].at(-1);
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
/** Small ones come from the first since 2026, the others from the second. The content policy names them too. */
const PICTURES = /^https:\/\/(?:thumb|upload)\.wikimedia\.org\//;
const LONGEST_INTRO = 420;
/** Its first sentences. */
function introOf(text: string): string {
  const all = plainText(text.trim().split('\n')[0]!.replace(/&/g, '&amp;').replace(/</g, '&lt;'));
  if (all.length <= LONGEST_INTRO) return all;
  const some = all.slice(0, LONGEST_INTRO);
  const end = Math.max(...['. ', '! ', '? '].map((e) => some.lastIndexOf(e)));
  return end > LONGEST_INTRO / 3 ? some.slice(0, end + 1) : `${some.slice(0, some.lastIndexOf(' '))}…`;
}
const isNoun = (entry: Entry): boolean => entry.meanings.some((m) => /^(proper )?noun$/i.test(m.kind));

/**
 * What Wikipedia says of the word, or of the one that it is a form of; also of a name that Wiktionary doesn't know. It
 * shows under its own title, so that the reader sees what it is about. Null: there is none, it lists meanings, only a
 * part of an article speaks of it, or the word names no thing.
 */
export function articleOf(word: string, entries: Entry[], tag: string, fetchFn: typeof fetch, signal?: AbortSignal): Promise<Article | null> {
  const language = languageOf(tag);
  if (entries.length && !entries.some(isNoun)) return Promise.resolve(null);
  const names = entries.length ? entries.filter(isNoun).map((e) => e.word).reverse() : [core(word, language) || straight(word)];
  const isEnglish = !entries.length || entries.at(-1)!.language === 'English';
  return limited(ASK_MS, signal, async (ends) => {
    const read = async (from: string, name: string): Promise<Article | null> => {
      const words = new URLSearchParams({
        action: 'query', format: 'json', formatversion: '2', origin: '*', redirects: '1', prop: 'pageimages|pageprops|extracts|description', ppprop: 'disambiguation', piprop: 'thumbnail', pithumbsize: String(PICTURE_PX), exintro: '1', explaintext: '1', titles: name,
      });
      const query = record(record(await ask(`${from}/w/api.php?${words}`, fetchFn, ends)).query);
      const { title, missing, invalid, pageprops, thumbnail, extract, description } = record(list(query.pages)[0]);
      if (missing || invalid || typeof title !== 'string' || 'disambiguation' in record(pageprops)) return null;
      if (list(query.redirects).some((r) => record(r).tofragment)) return null;
      const { source } = record(thumbnail);
      const picture = typeof source === 'string' && PICTURES.test(source) ? source : null;
      const text = typeof extract === 'string' ? introOf(extract) : '';
      if (!picture && !text) return null;
      return { title: plainText(title), about: typeof description === 'string' ? plainText(description) : '', text, picture, page: `${from}/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}` };
    };
    // Another language's word can mean something else in the English one.
    for (const site of new Set([language, ...(isEnglish ? ['en'] : [])])) {
      for (const name of new Set(names)) {
        const found = await read(`https://${site}.wikipedia.org`, name);
        if (found) return found;
      }
    }
    return null;
  });
}
