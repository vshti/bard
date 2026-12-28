/** The fonts of the page (plan 4.3.1): those Bard brings, those a device has, and files of the reader's own. */
export type FontKind = 'serif' | 'sans' | 'other' | 'code';

interface Font {
  name: string;
  family: string;
  kind: FontKind;
  /** What stands in while it is loading, and for letters it lacks. */
  fallback: string;
  /** The start of its files' names; none for one that devices have. */
  files?: string;
  sets?: Array<'latin' | 'latin-ext'>;
  /** One file for every weight; else one for 400 and one for 700. */
  variable?: boolean;
  /** Without one of its own, the browser slants the upright letters. */
  italic?: boolean;
  bold?: boolean;
}

const BOTH: Array<'latin' | 'latin-ext'> = ['latin', 'latin-ext'];
const SERIF = 'Georgia, serif';
const SANS = 'Verdana, sans-serif';
const MONO = 'ui-monospace, Menlo, Consolas, monospace';
const brought = (kind: FontKind, name: string, files: string, more: Partial<Font> = {}): Font => ({
  kind, name, family: `Bard ${name}`, files, sets: BOTH, variable: true, italic: true, bold: true, fallback: kind === 'serif' ? SERIF : kind === 'code' ? MONO : SANS, ...more,
});

export const BOOKERLY = 'bookerly';
export const FONTS = {
  literata: brought('serif', 'Literata', 'literata'),
  bitter: brought('serif', 'Bitter', 'bitter'),
  merriweather: brought('serif', 'Merriweather', 'merriweather'),
  vollkorn: brought('serif', 'Vollkorn', 'vollkorn'),
  'pt-serif': brought('serif', 'PT Serif', 'pt-serif', { variable: false }),
  'roboto-slab': brought('serif', 'Roboto Slab', 'roboto-slab', { italic: false }),
  georgia: { kind: 'serif', name: 'Georgia', family: 'Georgia', fallback: "'Times New Roman', serif" },
  times: { kind: 'serif', name: 'Times New Roman', family: 'Times New Roman', fallback: 'Times, serif' },
  /** Amazon's, and not Bard's to pass on: the device's own, or files the reader adds. */
  [BOOKERLY]: { kind: 'serif', name: 'Bookerly', family: 'Bookerly', fallback: SERIF },
  atkinson: brought('sans', 'Atkinson', 'atkinson-hyperlegible', { variable: false }),
  roboto: brought('sans', 'Roboto', 'roboto'),
  'noto-sans': brought('sans', 'Noto Sans', 'noto-sans'),
  'open-sans': brought('sans', 'Open Sans', 'open-sans'),
  'pt-sans': brought('sans', 'PT Sans', 'pt-sans', { variable: false }),
  helvetica: { kind: 'sans', name: 'Helvetica', family: 'Helvetica Neue', fallback: 'Helvetica, Arial, sans-serif' },
  opendyslexic: brought('other', 'OpenDyslexic', 'opendyslexic', { variable: false, sets: ['latin'] }),
  'fira-code': brought('code', 'Fira Code', 'fira-code', { italic: false }),
  'pt-mono': brought('code', 'PT Mono', 'pt-mono', { variable: false, italic: false, bold: false }),
} satisfies Record<string, Font>;
const known: Record<string, Font> = FONTS;

/** One file of a family the reader added. `url` is a blob of this page. */
export interface OwnFace {
  url: string;
  weight: number;
  italic: boolean;
  variable: boolean;
}
export interface OwnFamily {
  /** `own-…`; Bookerly's is `bookerly`. */
  id: string;
  name: string;
  faces: OwnFace[];
}

export const isFont = (id: string, own: OwnFamily[]): boolean => id === 'book' || (id in known && known[id]!.kind !== 'code') || own.some((f) => f.id === id);
export const isCodeFont = (id: string): boolean => id === 'device' || known[id]?.kind === 'code';

/** One family a file set: the browser asks for the second only when a letter isn't in the first. */
const setName = (family: string, set: string): string => (set === 'latin' ? family : `${family} Ext`);
/** The reader's own go by a name of Bard's: what a file calls itself never gets into a style sheet. */
const numbers = new Map<string, number>();
function ownName({ id }: OwnFamily): string {
  if (!numbers.has(id)) numbers.set(id, numbers.size);
  return `Bard Own ${numbers.get(id)}`;
}

const face = (family: string, style: string, weight: string | number, src: string): string =>
  `@font-face{font-family:"${family}";font-style:${style};font-weight:${weight};font-display:swap;src:${src}}`;

export function fontFaces(id: string, base: string, own: OwnFamily[] = []): string {
  const mine = own.find((f) => f.id === id);
  if (mine) {
    return mine.faces.map((f) => face(ownName(mine), f.italic ? 'italic' : 'normal', f.variable ? '100 900' : f.weight, `url("${f.url}")`)).join('\n');
  }
  const font = known[id];
  if (!font?.files) return '';
  const { family, files, sets = [], variable, italic, bold } = font;
  const weights: Array<[string, string | number]> = variable ? [['wght', '100 900']] : [['400', 400], ...(bold ? [['700', 700] as [string, number]] : [])];
  return sets
    .flatMap((set) =>
      weights.flatMap(([file, weight]) =>
        ['normal', ...(italic ? ['italic'] : [])].map((style) => face(setName(family, set), style, weight, `url("${base}${files}-${set}-${file}-${style}.woff2") format("woff2")`)),
      ),
    )
    .join('\n');
}

/** For `font-family`; null leaves it to the book, or to the device. */
export function fontFamily(id: string, own: OwnFamily[] = []): string | null {
  const mine = own.find((f) => f.id === id);
  const font = known[id];
  if (!mine && !font) return null;
  const names = [...(font && !font.files ? [font.family] : []), ...(mine ? [ownName(mine)] : []), ...(font?.sets ?? []).map((set) => setName(font!.family, set))];
  return [...names.map((n) => `"${n}"`), font?.fallback ?? SERIF].join(',');
}
