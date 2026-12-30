/**
 * The colours of the page (plan 4.3.1): each theme once for a light page and once for a dark one. A theme says three
 * colours; the rest is reckoned from them. Most palettes are Readest's (AGPL, as Bard).
 */
import type { KeyValueStore } from '../../platform/types';

export interface Colours {
  bg: string;
  fg: string;
  /** `fg` as Bard's own words use it: it can always be read, whatever the reader chose. */
  ink: string;
  dim: string;
  bar: string;
  line: string;
  acc: string;
  /** On `acc`. */
  on: string;
}
export interface Palette {
  bg: string;
  fg: string;
  acc: string;
}
export interface Theme {
  id: string;
  name: string;
  light: Palette;
  dark: Palette;
}
export type Mode = 'light' | 'dark' | 'auto';

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hexOf = (c: number[]): string => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
/** So much of `b` in `a`. */
const mix = (a: string, b: string, share: number): string => {
  const [x, y] = [rgb(a), rgb(b)];
  return hexOf(x.map((v, i) => v + (y[i]! - v) * share));
};
const lightness = (hex: string): number => {
  const [r, g, b] = rgb(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG 2: 1 to 21. */
export function contrast(a: string, b: string): number {
  const [x, y] = [lightness(a), lightness(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** `colour`, moved towards `to` as far as it takes to be read on all of `on`. */
function readable(colour: string, to: string, on: string[], least: number): string {
  for (let share = 0; share < 1; share += 0.02) {
    const c = mix(colour, to, share);
    if (on.every((bg) => contrast(c, bg) >= least)) return c;
  }
  return to;
}

const isDarkPage = (p: Palette): boolean => lightness(p.bg) < 0.18;

export function coloursOf(p: Palette): Colours {
  const end = isDarkPage(p) ? '#ffffff' : '#000000';
  const bar = isDarkPage(p) ? mix(p.bg, '#ffffff', 0.05) : mix(p.bg, contrast(p.bg, '#ffffff') < 1.1 ? '#000000' : '#ffffff', 0.05);
  const on = [p.bg, bar];
  const acc = readable(p.acc, end, on, 4.6);
  return {
    bg: p.bg,
    fg: p.fg,
    ink: readable(p.fg, end, on, 4.6),
    dim: readable(mix(p.bg, p.fg, 0.62), end, on, 4.6),
    bar,
    line: mix(p.bg, p.fg, 0.18),
    acc,
    on: contrast(acc, '#ffffff') > contrast(acc, '#101012') ? '#ffffff' : '#101012',
  };
}

export interface CardColours extends Pick<Colours, 'ink' | 'dim' | 'acc' | 'on'> {
  /** From here at the top to `foot`. */
  head: string;
  foot: string;
}
/** A panel beside the page, in a little of `tone`, the cover's: whatever that is, all on it can be read. */
export function cardOf(c: Colours, tone: string): CardColours {
  const end = lightness(c.bg) < 0.18 ? '#ffffff' : '#000000';
  // A page between light and dark has little room for it.
  let share = 0.16;
  while (share > 0 && contrast(end, mix(c.bar, tone, share)) < 4.6) share -= 0.02;
  share = Math.max(0, share);
  const [head, foot] = [mix(c.bar, tone, share), mix(c.bar, tone, share / 4)];
  const on = [c.bg, head, foot];
  const acc = readable(c.acc, end, on, 4.6);
  return {
    head,
    foot,
    ink: readable(c.ink, end, on, 4.6),
    dim: readable(c.dim, end, on, 4.6),
    acc,
    on: contrast(acc, '#ffffff') > contrast(acc, '#101012') ? '#ffffff' : '#101012',
  };
}

const theme = (id: string, name: string, light: [string, string, string], dark: [string, string, string]): Theme => {
  const palette = ([bg, fg, acc]: [string, string, string]): Palette => ({ bg, fg, acc });
  return { id, name, light: palette(light), dark: palette(dark) };
};

export const THEMES: Theme[] = [
  theme('bard', 'Bard', ['#ffffff', '#1b1b1e', '#6b5310'], ['#0b0b0d', '#d6d3cc', '#f0d68e']),
  theme('quiet', 'Quiet', ['#f5f4f0', '#33312d', '#74501a'], ['#000000', '#b9b6af', '#f0d68e']),
  theme('sepia', 'Sepia', ['#eadfc8', '#3a2f22', '#74501a'], ['#342e25', '#ffd595', '#48d1cc']),
  theme('contrast', 'Contrast', ['#ffffff', '#000000', '#1f5f9c'], ['#000000', '#ffffff', '#88ccee']),
  theme('gray', 'Gray', ['#e0e0e0', '#222222', '#4488cc'], ['#444444', '#c6c6c6', '#88ccee']),
  theme('grass', 'Grass', ['#d7dbbd', '#232c16', '#177b4d'], ['#333627', '#d8deba', '#a6d608']),
  theme('cherry', 'Cherry', ['#f0d1d5', '#4e1609', '#de3838'], ['#462f32', '#e5c4c8', '#ff646e']),
  theme('sky', 'Sky', ['#cedef5', '#262d48', '#2d53e5'], ['#282e47', '#babee1', '#ff646e']),
  theme('sunset', 'Sunset', ['#fff7f0', '#423126', '#fe6b64'], ['#3c2b25', '#f6e1d7', '#ff9c94']),
  theme('solarized', 'Solarized', ['#fdf6e3', '#586e75', '#268bd2'], ['#002b36', '#93a1a1', '#268bd2']),
  theme('gruvbox', 'Gruvbox', ['#fbf1c7', '#3c3836', '#076678'], ['#282828', '#ebdbb2', '#83a598']),
  theme('nord', 'Nord', ['#eceff4', '#2e3440', '#5e81ac'], ['#2e3440', '#d8dee9', '#88c0d0']),
];

/** The four of plan 4.2, as they were drawn. */
const DRAWN: Record<string, Omit<Colours, 'ink'>> = {
  'bard/dark': { bg: '#0b0b0d', fg: '#d6d3cc', dim: '#96949b', bar: '#17171b', line: '#2a2a30', acc: '#f0d68e', on: '#14121f' },
  'quiet/dark': { bg: '#000000', fg: '#b9b6af', dim: '#8b8990', bar: '#111114', line: '#26262b', acc: '#f0d68e', on: '#14121f' },
  'sepia/light': { bg: '#eadfc8', fg: '#3a2f22', dim: '#6b5c48', bar: '#f3ead7', line: '#d3c4a6', acc: '#74501a', on: '#fff8ea' },
  'bard/light': { bg: '#ffffff', fg: '#1b1b1e', dim: '#62626a', bar: '#f4f4f6', line: '#dcdce1', acc: '#6b5310', on: '#ffffff' },
};

/** To start one's own from. */
export const TEMPLATES: Array<Pick<Theme, 'light' | 'dark'>> = [
  { light: { bg: '#f3f3f3', fg: '#2b2b2b', acc: '#3c5a72' }, dark: { bg: '#1a1c1f', fg: '#d0d0d0', acc: '#486e8a' } },
  { light: { bg: '#f5ecf8', fg: '#3f2f3c', acc: '#7b5291' }, dark: { bg: '#3a2c3d', fg: '#d6cadd', acc: '#bda0cc' } },
  { light: { bg: '#defcd9', fg: '#2b2b2b', acc: '#00796b' }, dark: { bg: '#273c33', fg: '#c8e6c9', acc: '#26a69a' } },
];

export const themeOf = (id: string, own: Theme[]): Theme => THEMES.find((t) => t.id === id) ?? own.find((t) => t.id === id) ?? THEMES[0]!;
export const isNight = (mode: Mode, prefersDark: boolean): boolean => (mode === 'auto' ? prefersDark : mode === 'dark');

/** `dark`: what the browser draws its own parts for. An own theme can be dark in both. */
export function paletteNow(t: Theme, night: boolean): { colours: Colours; dark: boolean } {
  const palette = night ? t.dark : t.light;
  const drawn = DRAWN[`${t.id}/${night ? 'dark' : 'light'}`];
  return { colours: drawn ? { ...drawn, ink: drawn.fg } : coloursOf(palette), dark: isDarkPage(palette) };
}

/** Plan 4b: all that an e-ink screen shows well. */
export function inkPalette(night: boolean): { colours: Colours; dark: boolean } {
  const [paper, ink, dim] = night ? ['#000000', '#ffffff', '#cccccc'] : ['#ffffff', '#000000', '#333333'];
  return { colours: { bg: paper, fg: ink, ink, dim, bar: paper, line: ink, acc: ink, on: paper }, dark: night };
}

// ---- the reader's own, on this device

const KEY = 'reading-themes';
export const MOST_THEMES = 50;
const NAME_LENGTH = 40;
const isColour = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
const isPalette = (v: unknown): v is Palette => {
  const p = v as Palette | null;
  return typeof p === 'object' && p !== null && isColour(p.bg) && isColour(p.fg) && isColour(p.acc);
};
const paletteOnly = ({ bg, fg, acc }: Palette): Palette => ({ bg, fg, acc });

export async function loadThemes(local: KeyValueStore): Promise<Theme[]> {
  const stored = await local.get<unknown>(KEY).catch(() => undefined);
  if (!Array.isArray(stored)) return [];
  return (stored as Array<Partial<Theme> | null>).flatMap((t) =>
    t && typeof t.id === 'string' && t.id.startsWith('own-') && typeof t.name === 'string' && isPalette(t.light) && isPalette(t.dark)
      ? [{ id: t.id, name: t.name.slice(0, NAME_LENGTH), light: paletteOnly(t.light), dark: paletteOnly(t.dark) }]
      : [],
  );
}

export const saveThemes = (local: KeyValueStore, themes: Theme[]): Promise<void> => local.set(KEY, themes.slice(0, MOST_THEMES));
