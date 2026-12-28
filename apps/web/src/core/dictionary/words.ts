/** Plan 4.4: the language of a book, and how a word of its text is spelled in a dictionary. */

/** The three-letter codes that some books have, for the ones that sites and dictionaries go by. */
const SHORTER: Record<string, string> = {
  eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', por: 'pt', dut: 'nl', nld: 'nl', rus: 'ru', swe: 'sv', nor: 'no',
  dan: 'da', fin: 'fi', pol: 'pl', cze: 'cs', ces: 'cs', gre: 'el', ell: 'el', lat: 'la', cat: 'ca', jpn: 'ja', chi: 'zh', zho: 'zh', kor: 'ko',
  tur: 'tr', hun: 'hu', ukr: 'uk', rum: 'ro', ron: 'ro', ara: 'ar', heb: 'he', gle: 'ga', wel: 'cy', cym: 'cy', ice: 'is', isl: 'is',
  // "Not known", "several" and "none".
  und: 'en', mul: 'en', zxx: 'en',
};

/** `en-GB` and `eng` are `en`; anything that is no language is English. */
export function languageOf(tag: string | undefined): string {
  const code = /^([a-z]{2,3})(?:[-_]|$)/i.exec(tag ?? '')?.[1]!.toLowerCase() ?? 'en';
  return SHORTER[code] ?? code;
}

/** Printed books have the curly one, dictionaries the straight one. */
export const straight = (word: string): string => word.replace(/[’ʼ]/g, "'");

/** The word without what only its place in the sentence adds: the captain's, l'homme. Null when nothing does. */
export function core(word: string, language: string): string | null {
  const w = straight(word);
  const found = language === 'en' ? /^(.*[^'])'s?$/i.exec(w)?.[1]
    : ['fr', 'it', 'ca'].includes(language) ? /^(?:[cdjlmnstv]|qu|jusqu|lorsqu|puisqu|un|dell|nell|all|dall|sull|quest|quell)'(.{2,})$/i.exec(w)?.[1]
    : null;
  return found ?? null;
}

/** Google's page about a word. */
export const googleFor = (word: string): string => `https://www.google.com/search?${new URLSearchParams({ q: word })}`;
