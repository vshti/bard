/** How the page looks (plan 4.2 Task 5): chosen by the reader, kept on this device only. */
import type { KeyValueStore } from '../../platform/types';

export interface Look {
  colour: 'night' | 'black' | 'sepia' | 'white';
  /** Pixels. */
  size: number;
  /** `book`: what the book says. */
  font: 'book' | 'literata' | 'georgia' | 'atkinson' | 'opendyslexic';
  lines: 'tight' | 'normal' | 'airy';
  margins: 'narrow' | 'normal' | 'wide';
  align: 'even' | 'left';
  hyphens: boolean;
  flow: 'pages' | 'scrolling';
  animate: boolean;
  /** 2 only where there is room for them. */
  columns: 1 | 2;
  /** The sentence that is spoken shows (plan 4.3). */
  voiceMark: boolean;
}

export const SMALLEST = 12;
export const LARGEST = 36;
/** Two columns from this width on, and only on a page that is wider than high. */
export const TWO_COLUMNS_FROM = 1000;

export interface Colours {
  bg: string;
  fg: string;
  dim: string;
  bar: string;
  line: string;
  acc: string;
  /** On `acc`. */
  on: string;
}

/** The boards' colours. */
export const COLOURS: Record<Look['colour'], Colours> = {
  night: { bg: '#0b0b0d', fg: '#d6d3cc', dim: '#96949b', bar: '#17171b', line: '#2a2a30', acc: '#f0d68e', on: '#14121f' },
  black: { bg: '#000000', fg: '#b9b6af', dim: '#8b8990', bar: '#111114', line: '#26262b', acc: '#f0d68e', on: '#14121f' },
  sepia: { bg: '#eadfc8', fg: '#3a2f22', dim: '#6b5c48', bar: '#f3ead7', line: '#d3c4a6', acc: '#74501a', on: '#fff8ea' },
  white: { bg: '#ffffff', fg: '#1b1b1e', dim: '#62626a', bar: '#f4f4f6', line: '#dcdce1', acc: '#6b5310', on: '#ffffff' },
};
export const isDark = (colour: Look['colour']): boolean => colour === 'night' || colour === 'black';

export const LINES: Record<Look['lines'], number> = { tight: 1.4, normal: 1.6, airy: 1.85 };
export const MARGINS: Record<Look['margins'], number> = { narrow: 18, normal: 26, wide: 38 };

interface FontFiles {
  family: string;
  fallback: string;
  /** The start of its files' names; none for one that devices have. */
  files?: string;
  sets: string[];
}
export const FONTS: Record<Exclude<Look['font'], 'book'>, FontFiles> = {
  literata: { family: 'Bard Literata', fallback: 'Georgia, serif', files: 'literata', sets: ['latin', 'latin-ext'] },
  georgia: { family: 'Georgia', fallback: "'Times New Roman', serif", sets: [] },
  atkinson: { family: 'Bard Atkinson', fallback: 'Verdana, sans-serif', files: 'atkinson-hyperlegible', sets: ['latin', 'latin-ext'] },
  opendyslexic: { family: 'Bard OpenDyslexic', fallback: 'Verdana, sans-serif', files: 'opendyslexic', sets: ['latin'] },
};

/** One family a file set: the browser asks for the second only when a letter isn't in the first. */
const setName = (family: string, set: string): string => (set === 'latin' ? family : `${family} Ext`);

function fontFaces(font: Look['font'], base: string): string {
  if (font === 'book') return '';
  const { family, files, sets } = FONTS[font];
  return sets
    .flatMap((set) =>
      [400, 700].flatMap((weight) =>
        ['normal', 'italic'].map(
          (style) =>
            `@font-face{font-family:"${setName(family, set)}";font-style:${style};font-weight:${weight};font-display:swap;` +
            `src:url("${base}${files}-${set}-${weight}-${style}.woff2") format("woff2")}`,
        ),
      ),
    )
    .join('\n');
}

/** For `font-family`; null leaves it to the book. */
export function fontFamily(font: Look['font']): string | null {
  if (font === 'book') return null;
  const { family, fallback, sets } = FONTS[font];
  return [...(sets.length ? sets.map((set) => setName(family, set)) : [family]).map((f) => `"${f}"`), fallback].join(',');
}

/** Drawings and formulas keep what they are drawn with. */
const NOT_TEXT = 'svg,svg *,math,math *';
const HEADINGS = 'h1,h2,h3,h4,h5,h6';

/**
 * Two style sheets for a chapter: before the book's own, for what it doesn't
 * say, and after them, for what the reader says. The page's colours win over
 * the book's; pictures stay as they are. Where the book says "even" or "left"
 * it takes the reader's choice (see `rewriteCss`); centred text stays centred.
 */
export function chapterStyles(l: Look, fontBase: string): [before: string, after: string] {
  const c = COLOURS[l.colour];
  const family = fontFamily(l.font);
  const align = l.align === 'even' ? 'justify' : 'start';
  const hyphens = l.hyphens ? 'auto' : 'manual';
  const before = `
html{font-family:Georgia,"Times New Roman",serif;text-align:${align};orphans:2;widows:2}
${HEADINGS},caption,figcaption,th{text-align:start}
img{max-width:100%}
`;
  const after = `
${fontFaces(l.font, fontBase)}
:root{--bard-align:${align};color-scheme:${isDark(l.colour) ? 'dark' : 'light'}}
${HEADINGS}{--bard-align:start}
html{background:${c.bg} !important;color:${c.fg} !important;font-size:${l.size}px !important;line-height:${LINES[l.lines]} !important;-webkit-text-size-adjust:none !important;text-size-adjust:none !important;-webkit-hyphens:${hyphens} !important;hyphens:${hyphens} !important;hyphenate-limit-chars:6 3 3;-webkit-tap-highlight-color:transparent}
body{font-size:1rem;color:inherit !important;background:none !important;line-height:inherit !important}
body *:not(${NOT_TEXT}){color:inherit !important;background:none !important;text-shadow:none !important;-webkit-text-fill-color:currentcolor !important;border-color:currentcolor !important}
body *:not(${NOT_TEXT})::before,body *:not(${NOT_TEXT})::after{color:inherit !important;background:none !important;text-shadow:none !important;-webkit-text-fill-color:currentcolor !important}
body *:not(${NOT_TEXT},${HEADINGS},sup,sub){line-height:inherit !important}
${HEADINGS}{line-height:1.25 !important;-webkit-hyphens:manual !important;hyphens:manual !important}
sup,sub{line-height:0 !important}
pre,code,kbd,samp{-webkit-hyphens:manual !important;hyphens:manual !important}
pre{white-space:pre-wrap !important}
${family ? `html,body,body *:not(${NOT_TEXT},pre,code,kbd,samp,pre *,code *){font-family:${family} !important}` : ''}
a[href],a[data-bard-outside]{color:${c.acc} !important;-webkit-text-fill-color:${c.acc} !important;cursor:pointer}
*,*::before,*::after{animation:none !important;transition:none !important;scroll-behavior:auto !important}
::highlight(bard-spoken){background-color:color-mix(in srgb,${c.acc} 30%,${c.bg})}
::highlight(bard-found){background-color:${c.acc};color:${c.on}}
`;
  return [before, after];
}

const reducedMotion = (): boolean => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function defaultLook(): Look {
  return {
    colour: 'night', size: 18, font: 'book', lines: 'normal', margins: 'normal', align: 'even', hyphens: true, flow: 'pages', animate: !reducedMotion(), columns: 2, voiceMark: true,
  };
}

const CHOICES: { [K in keyof Look]?: ReadonlyArray<Look[K]> } = {
  colour: ['night', 'black', 'sepia', 'white'],
  font: ['book', 'literata', 'georgia', 'atkinson', 'opendyslexic'],
  lines: ['tight', 'normal', 'airy'],
  margins: ['narrow', 'normal', 'wide'],
  align: ['even', 'left'],
  hyphens: [true, false],
  flow: ['pages', 'scrolling'],
  animate: [true, false],
  columns: [1, 2],
  voiceMark: [true, false],
};

/** What is stored may be of another version, or damaged: each value counts by itself. */
function readLook(stored: unknown, fallback: Look): Look {
  const look: Look = { ...fallback };
  if (typeof stored !== 'object' || stored === null) return look;
  const from = stored as Record<string, unknown>;
  for (const [key, choices] of Object.entries(CHOICES) as Array<[keyof Look, readonly unknown[]]>) {
    if (choices.includes(from[key])) Object.assign(look, { [key]: from[key] });
  }
  if (Number.isFinite(from.size)) look.size = Math.min(LARGEST, Math.max(SMALLEST, Math.round(from.size as number)));
  return look;
}

const LOOK_KEY = 'reading-look';
const ownKey = (bookId: string): string => `${LOOK_KEY}/${bookId}`;

/** `own`: this look is only for this book. */
export async function loadLook(local: KeyValueStore, bookId: string): Promise<{ look: Look; own: boolean }> {
  const read = (key: string): Promise<unknown> => local.get<unknown>(key).catch(() => undefined);
  const forAll = readLook(await read(LOOK_KEY), defaultLook());
  const mine = await read(ownKey(bookId));
  return typeof mine === 'object' && mine !== null ? { look: readLook(mine, forAll), own: true } : { look: forAll, own: false };
}

export async function saveLook(local: KeyValueStore, bookId: string, look: Look, own: boolean): Promise<void> {
  if (own) return local.set(ownKey(bookId), look);
  await local.set(LOOK_KEY, look);
  await local.del(ownKey(bookId));
}

/** Back to the look of all books, which it returns. */
export async function dropOwnLook(local: KeyValueStore, bookId: string): Promise<Look> {
  await local.del(ownKey(bookId));
  return (await loadLook(local, bookId)).look;
}
