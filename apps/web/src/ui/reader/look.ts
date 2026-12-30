/** How the page looks (plan 4.2 Task 5): chosen by the reader, kept on this device only. */
import type { KeyValueStore } from '../../platform/types';
import { fontFaces, fontFamily, isCodeFont, isFont, type OwnFamily } from './fonts';
import { inkPalette, isNight, paletteNow, themeOf, type Colours, type Mode, type Theme } from './themes';

export interface Look {
  mode: Mode;
  /** Of `THEMES`, or one of the reader's own. */
  theme: string;
  bookColours: boolean;
  /** On an e-ink screen, which has no themes: white on black. */
  inkNight: boolean;
  /** Pictures' colours are turned round on a dark page. */
  invert: boolean;
  /** The sentence that is spoken shows (plan 4.3). */
  voiceMark: boolean;
  /** By a shade behind it, or by the colour of its words (plan 6.2). */
  voiceColour: 'shade' | 'text';
  /** While it speaks, the rest of the page is faint. */
  voiceDim: boolean;

  /** Pixels. */
  size: number;
  /** No text of the book is smaller. */
  least: number;
  weight: number;
  /** `book`: what the book says. */
  font: string;
  code: string;

  lines: number;
  /** In ems; null leaves it to the book. */
  paragraph: number | null;
  indent: number | null;
  words: number;
  letters: number;
  align: 'even' | 'left';
  hyphens: boolean;
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** At most: fewer where there is no room for them. */
  columns: number;
  gap: number;
  /** Null: about 70 letters. */
  columnWidth: number | null;
  columnHeight: number;

  flow: 'pages' | 'scrolling';
  animate: boolean;
  hideScrollbar: boolean;
  tapTurns: boolean;
  swipeTurns: boolean;
  /** Both sides of the page go forward. */
  bothForward: boolean;
  swapSides: boolean;
  /** The lines above and below the text. */
  head: boolean;
  progress: 'off' | 'page' | 'percent';
  pagesLeft: boolean;
  timeLeft: boolean;
  clock: 'off' | '12' | '24';
  battery: boolean;
  bar: boolean;
  lineSize: number;
  lineOpacity: number;
  awake: boolean;
}

export type NumberKey = { [K in keyof Look]: number extends Look[K] ? K : never }[keyof Look];
export interface Limits {
  from: number;
  to: number;
  step: number;
}
export const LIMITS: Record<NumberKey, Limits> = {
  size: { from: 8, to: 72, step: 1 },
  least: { from: 1, to: 72, step: 1 },
  weight: { from: 100, to: 900, step: 100 },
  lines: { from: 1, to: 3, step: 0.05 },
  paragraph: { from: 0, to: 4, step: 0.1 },
  indent: { from: -2, to: 4, step: 0.5 },
  words: { from: -4, to: 8, step: 0.5 },
  letters: { from: -2, to: 4, step: 0.5 },
  top: { from: 0, to: 144, step: 4 },
  bottom: { from: 0, to: 144, step: 4 },
  left: { from: 0, to: 144, step: 2 },
  right: { from: 0, to: 144, step: 2 },
  columns: { from: 1, to: 4, step: 1 },
  gap: { from: 0, to: 200, step: 4 },
  columnWidth: { from: 200, to: 2000, step: 50 },
  columnHeight: { from: 400, to: 3000, step: 50 },
  lineSize: { from: 8, to: 24, step: 1 },
  lineOpacity: { from: 0.1, to: 1, step: 0.05 },
};
const CAN_BE_NULL: ReadonlyArray<keyof Look> = ['paragraph', 'indent', 'columnWidth'];

/** Onto the next step, within the limits. */
export function fitted(key: NumberKey, value: number): number {
  const { from, to, step } = LIMITS[key];
  return +(from + Math.round((Math.min(to, Math.max(from, value)) - from) / step) * step).toFixed(2);
}

/** Several columns from this width on, and only on a page that is wider than high. */
export const TWO_COLUMNS_FROM = 1000;
/** A third and a fourth only when each has this much. */
const LEAST_COLUMN = 300;
export const columnsAt = (l: Pick<Look, 'columns' | 'size'>, width: number, height: number): number =>
  width < TWO_COLUMNS_FROM || width <= height ? 1 : Math.min(l.columns, Math.max(2, Math.floor(width / Math.max(LEAST_COLUMN, 12.5 * l.size))));

/** A look with all that depends on the device and on what the reader made: what a page is drawn with. */
export interface Drawn extends Look {
  colours: Colours;
  dark: boolean;
  /** Black and white alone: lines say what a colour would. */
  eInk: boolean;
  /** The reader's own fonts. */
  own: OwnFamily[];
}
export function draw(look: Look, { prefersDark = true, themes = [] as Theme[], own = [] as OwnFamily[], eInk = false } = {}): Drawn {
  // What was chosen for another screen stays stored.
  if (eInk) return { ...look, animate: false, bookColours: false, invert: false, lineOpacity: 1, voiceColour: 'shade', voiceDim: false, eInk, own, ...inkPalette(look.inkNight) };
  return { ...look, eInk, own, ...paletteNow(themeOf(look.theme, themes), isNight(look.mode, prefersDark)) };
}

/** So much of its colour a faint word keeps: it can be read by who looks for it. */
const DIM_PERCENT = 40;
const words = (colour: string): string => `color:${colour};-webkit-text-fill-color:${colour}`;

/** Drawings and formulas keep what they are drawn with. */
const NOT_TEXT = 'svg,svg *,math,math *';
const HEADINGS = 'h1,h2,h3,h4,h5,h6';
const BLOCKS = 'p,div,li,dd,dt,blockquote,span,a,i,em,b,strong';

/**
 * Two style sheets for a chapter: before the book's own, for what it doesn't
 * say, and after them, for what the reader says. The page's colours win over
 * the book's; pictures stay as they are. Where the book says "even" or "left"
 * it takes the reader's choice (see `rewriteCss`); centred text stays centred.
 */
export function chapterStyles(l: Drawn, fontBase: string): [before: string, after: string] {
  const c = l.colours;
  const family = l.font === 'book' ? null : fontFamily(l.font, l.own);
  const code = l.code === 'device' ? null : fontFamily(l.code);
  const align = l.align === 'even' ? 'justify' : 'start';
  const hyphens = l.hyphens ? 'auto' : 'manual';
  const before = `
html{font-family:Georgia,"Times New Roman",serif;text-align:${align};orphans:2;widows:2}
${HEADINGS},caption,figcaption,th{text-align:start}
img{max-width:100%}
small,sup,sub{font-size:max(var(--bard-least,0px),.83em)}
`;
  // The sentence in the page's own colours, on its ground: in a book that keeps its colours there may be boxes of others.
  // Not by a mark on the rest: a browser leaves the hyphens it makes out of that.
  const faint = `color-mix(in srgb,${c.fg} ${DIM_PERCENT}%,${c.bg})`;
  const isText = l.voiceMark && l.voiceColour === 'text';
  const spoken = l.eInk
    ? 'text-decoration:underline 2px'
    : [
        isText && words(c.acc),
        l.voiceMark && !isText && `background-color:color-mix(in srgb,${c.acc} 30%,${c.bg})`,
      ].filter(Boolean).join(';');
  const colours = l.bookColours
    ? ''
    : `body *:not(${NOT_TEXT}){color:inherit !important;background:none !important;text-shadow:none !important;-webkit-text-fill-color:currentcolor !important;border-color:currentcolor !important}
body *:not(${NOT_TEXT})::before,body *:not(${NOT_TEXT})::after{color:inherit !important;background:none !important;text-shadow:none !important;-webkit-text-fill-color:currentcolor !important}`;
  // Only what was changed: each rule for all the text makes a long chapter slower to lay out.
  const changed = [
    l.weight !== 400 && `html,body,body *:not(${NOT_TEXT},${HEADINGS},b,strong,th,b *,strong *,th *,h1 *,h2 *,h3 *,h4 *,h5 *,h6 *){font-weight:${l.weight} !important}`,
    l.weight !== 400 && `b,strong,th,${HEADINGS}{font-weight:${Math.min(900, l.weight + 300)} !important}`,
    l.words !== 0 && `html,${BLOCKS}{word-spacing:${l.words}px !important}`,
    l.letters !== 0 && `html,${BLOCKS}{letter-spacing:${l.letters}px !important}`,
    l.paragraph !== null && `p{margin-top:${l.paragraph}em !important;margin-bottom:${l.paragraph}em !important}`,
    l.indent !== null && `p{text-indent:${l.indent}em !important}`,
    l.invert && l.dark && 'img,svg:not(svg svg),video{filter:invert(1) hue-rotate(180deg) !important}',
    l.hideScrollbar && 'html{scrollbar-width:none !important}',
    code && `pre,code,kbd,samp,pre *,code *{font-family:${code} !important}`,
  ].filter(Boolean);
  const after = `
${fontFaces(l.font, fontBase, l.own)}
${code ? fontFaces(l.code, fontBase) : ''}
:root{--bard-align:${align};--bard-least:${l.least}px;color-scheme:${l.dark ? 'dark' : 'light'}}
${HEADINGS}{--bard-align:start}
html{background:${c.bg} !important;color:${c.fg} !important;font-size:${Math.max(l.size, l.least)}px !important;line-height:${l.lines} !important;-webkit-text-size-adjust:none !important;text-size-adjust:none !important;-webkit-hyphens:${hyphens} !important;hyphens:${hyphens} !important;hyphenate-limit-chars:6 3 3;-webkit-tap-highlight-color:transparent}
body{font-size:1rem;color:inherit !important;background:none !important;line-height:inherit !important}
${colours}
body *:not(${NOT_TEXT},${HEADINGS},sup,sub){line-height:inherit !important}
${HEADINGS}{line-height:1.25 !important;-webkit-hyphens:manual !important;hyphens:manual !important}
sup,sub{line-height:0 !important}
pre,code,kbd,samp{-webkit-hyphens:manual !important;hyphens:manual !important}
pre{white-space:pre-wrap !important}
${family ? `html,body,body *:not(${NOT_TEXT},pre,code,kbd,samp,pre *,code *){font-family:${family} !important}` : ''}
${changed.join('\n')}
a[href],a[data-bard-outside]{color:${c.acc} !important;-webkit-text-fill-color:${c.acc} !important;cursor:pointer}
*,*::before,*::after{animation:none !important;transition:none !important;scroll-behavior:auto !important}
${l.eInk ? 'a[href],a[data-bard-outside]{text-decoration:underline !important}' : ''}
${l.voiceMark ? `::highlight(bard-spoken){${spoken}}` : ''}
${l.voiceDim && !isText ? `html[data-bard-dim]::highlight(bard-spoken),html[data-bard-dim] *::highlight(bard-spoken){${words(c.fg)}${l.voiceMark ? '' : `;background-color:${c.bg}`}}` : ''}
${l.voiceDim ? `html[data-bard-dim],html[data-bard-dim] ${l.bookColours ? `body *:not(${NOT_TEXT})` : 'body a'}{color:${faint} !important;-webkit-text-fill-color:${faint} !important}` : ''}
::highlight(bard-found){background-color:${c.acc};color:${c.on}}
`;
  return [before, after];
}

export interface Fit {
  /** Outside of what the engine leaves free itself. */
  pad: { left: number; right: number };
  gap: number;
  columns: number;
  columnWidth: number;
  columnHeight: number;
}
/** At least so much of the page is text, whatever the margins say: a word a line, and three lines. */
const LEAST_LETTERS = 8;
/** Pages that touch would each count the edge of the other as theirs. */
const LEAST_GAP = 4;
/** The lines above and below the text, which never lie over it. */
const LINE_PX = 40;

/** How the engine lays out a page of this size: it keeps `gap` free at both sides, and between columns. */
export function fitPage(l: Look, width: number, height: number, scrolling = l.flow === 'scrolling'): Fit {
  const columns = scrolling ? 1 : columnsAt(l, width, height);
  const { size } = l;
  const least = Math.min(width, Math.max(LEAST_LETTERS * size * 0.55, 80));
  // Several columns have half a gap more at the sides, so that all of them stand evenly.
  const between = columns > 1 ? l.gap : 0;
  const share = Math.min(1, Math.max(0, width - least) / Math.max(1, l.left + l.right + between));
  const [left, right] = [l.left, l.right].map((m) => (m + between / 2) * share) as [number, number];
  const gap = Math.max(LEAST_GAP, columns > 1 ? Math.min(l.gap, (width - left - right - columns * 60) / (columns - 1)) : Math.min(left, right));
  const free = width - left - right;
  const wish = l.columnWidth ?? Math.round(36 * size);
  return {
    pad: { left: left - gap, right: right - gap },
    gap,
    columns,
    columnWidth: columns > 2 ? Math.min(wish, Math.floor(free / columns)) : wish,
    columnHeight: l.columnHeight,
  };
}
export const hasFoot = (l: Look): boolean => l.progress !== 'off' || l.pagesLeft || l.timeLeft || l.clock !== 'off' || l.battery || l.bar;
/** The margins above and below, with room left for three lines, and always for what stands there. */
export function fitHeight(l: Look, height: number): { top: number; bottom: number } {
  const least = { top: l.head ? LINE_PX : 0, bottom: hasFoot(l) ? LINE_PX : 0 };
  const more = { top: Math.max(0, l.top - least.top), bottom: Math.max(0, l.bottom - least.bottom) };
  const free = height - least.top - least.bottom - 3 * l.lines * l.size;
  const share = Math.min(1, Math.max(0, free) / Math.max(1, more.top + more.bottom));
  return { top: least.top + more.top * share, bottom: least.bottom + more.bottom * share };
}

const reducedMotion = (): boolean => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

export function defaultLook(): Look {
  return {
    mode: 'dark', theme: 'bard', bookColours: false, inkNight: false, invert: false, voiceMark: true, voiceColour: 'shade', voiceDim: false,
    size: 18, least: 8, weight: 400, font: 'book', code: 'device',
    lines: 1.6, paragraph: null, indent: null, words: 0, letters: 0, align: 'even', hyphens: true,
    top: 64, bottom: 44, left: 26, right: 26, columns: 2, gap: 52, columnWidth: null, columnHeight: 3000,
    flow: 'pages', animate: !reducedMotion(), hideScrollbar: false, tapTurns: true, swipeTurns: true, bothForward: false, swapSides: false,
    head: false, progress: 'percent', pagesLeft: true, timeLeft: false, clock: 'off', battery: false, bar: false, lineSize: 13, lineOpacity: 1,
    awake: false,
  };
}

/** What "Reset" of each tab of the sheet sets back. */
export const TABS = {
  font: ['size', 'least', 'weight', 'font', 'code'],
  layout: ['lines', 'paragraph', 'indent', 'words', 'letters', 'align', 'hyphens', 'top', 'bottom', 'left', 'right', 'columns', 'gap', 'columnWidth', 'columnHeight'],
  colours: ['mode', 'theme', 'bookColours', 'inkNight', 'invert', 'voiceMark', 'voiceColour', 'voiceDim'],
  page: ['flow', 'animate', 'hideScrollbar', 'tapTurns', 'swipeTurns', 'bothForward', 'swapSides', 'head', 'progress', 'pagesLeft', 'timeLeft', 'clock', 'battery', 'bar', 'lineSize', 'lineOpacity', 'awake'],
} satisfies Record<string, Array<keyof Look>>;
export type Tab = keyof typeof TABS;
export function resetTab(look: Look, tab: Tab): Look {
  const fresh = defaultLook();
  return { ...look, ...Object.fromEntries(TABS[tab].map((key) => [key, fresh[key]])) };
}

const CHOICES: { [K in keyof Look]?: ReadonlyArray<Look[K]> } = {
  mode: ['light', 'dark', 'auto'],
  voiceColour: ['shade', 'text'],
  align: ['even', 'left'],
  flow: ['pages', 'scrolling'],
  progress: ['off', 'page', 'percent'],
  clock: ['off', '12', '24'],
};

/** The words of plans 4.2 and 4.3, as numbers. */
function readFirst(from: Record<string, unknown>): Record<string, unknown> {
  const { colour, lines, margins, ...rest } = from;
  const said = <T>(table: Record<string, T>, word: unknown): T | undefined => (typeof word === 'string' && Object.hasOwn(table, word) ? table[word] : undefined);
  const side = said({ narrow: 18, normal: 26, wide: 38 }, margins);
  return {
    ...rest,
    ...said({ night: { mode: 'dark', theme: 'bard' }, black: { mode: 'dark', theme: 'quiet' }, sepia: { mode: 'light', theme: 'sepia' }, white: { mode: 'light', theme: 'bard' } }, colour),
    lines: said({ tight: 1.4, normal: 1.6, airy: 1.85 }, lines),
    ...(side === undefined ? {} : { left: side, right: side, gap: side * 2 }),
  };
}

/** What is stored may be of another version, or damaged: each value counts by itself. */
function readLook(stored: unknown, fallback: Look): Look {
  const look: Look = { ...fallback };
  if (typeof stored !== 'object' || stored === null) return look;
  let from = stored as Record<string, unknown>;
  if (!('v' in from)) from = readFirst(from);
  for (const key of Object.keys(fallback) as Array<keyof Look>) {
    const value = from[key];
    const isThere =
      key in LIMITS ? Number.isFinite(value) || (value === null && CAN_BE_NULL.includes(key))
      : key in CHOICES ? (CHOICES[key] as readonly unknown[]).includes(value)
      : typeof value === typeof fallback[key];
    if (isThere) Object.assign(look, { [key]: typeof value === 'number' ? fitted(key as NumberKey, value) : value });
  }
  // A theme or font that is gone shows as the first one, and is there again when it comes back.
  if (!isCodeFont(look.code)) look.code = fallback.code;
  if (!isFont(look.font, []) && !look.font.startsWith('own-')) look.font = fallback.font;
  return look;
}

const LOOK_KEY = 'reading-look';
const ownKey = (bookId: string): string => `${LOOK_KEY}/${bookId}`;
const VERSION = 2;

/** `own`: this look is only for this book. */
export async function loadLook(local: KeyValueStore, bookId: string): Promise<{ look: Look; own: boolean }> {
  const read = (key: string): Promise<unknown> => local.get<unknown>(key).catch(() => undefined);
  const forAll = readLook(await read(LOOK_KEY), defaultLook());
  const mine = await read(ownKey(bookId));
  // One of plan 4.2 or 4.3 looked as it did then, whatever new settings the others have now.
  return typeof mine === 'object' && mine !== null ? { look: readLook(mine, 'v' in mine ? forAll : defaultLook()), own: true } : { look: forAll, own: false };
}

export async function saveLook(local: KeyValueStore, bookId: string, look: Look, own: boolean): Promise<void> {
  if (own) return local.set(ownKey(bookId), { v: VERSION, ...look });
  await local.set(LOOK_KEY, { v: VERSION, ...look });
  await local.del(ownKey(bookId));
}

/** Back to the look of all books, which it returns. */
export async function dropOwnLook(local: KeyValueStore, bookId: string): Promise<Look> {
  await local.del(ownKey(bookId));
  return (await loadLook(local, bookId)).look;
}
