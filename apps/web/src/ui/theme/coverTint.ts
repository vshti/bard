/**
 * Cover tint (plan Task 15, Step 3).
 *
 * `dominantColors` buckets RGBA pixels at 4 bits per channel, ignores
 * near-black / near-white noise (shadows, page margins, JPEG dust), and
 * returns the average color of the two most frequent buckets. `applyTint`
 * publishes them as `--tint-1` / `--tint-2` on `:root`; app.css registers
 * those as `@property` colors so they transition over 600 ms. Plan 1.4: the app
 * itself is flat near-black; only the player shows a book's colours.
 */

/** Fallback tint used when no pixel survives the noise filter (mockup option B). */
export const DEFAULT_TINT: CoverColors = { primary: '#4e4376', secondary: '#2b5876', accent: '#8b7ff0' };

const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

/** Plan 1.2 Task 11: three swatches — the two most common, and the most vibrant. */
export interface CoverColors {
  primary: string;
  secondary: string;
  accent: string;
}

interface Bucket {
  count: number;
  r: number;
  g: number;
  b: number;
}

/** Chroma (max − min) under this on 0–255 counts as grey. */
const GREY_CHROMA = 24;

/**
 * Buckets pixels at 4 bits per channel, ignoring near-black and near-white
 * noise. Plan 1.2 Task 11: greys are skipped too when the cover has colour
 * (at least 3 % of its usable pixels); a greyscale cover takes the
 * placeholder hue for `seed` (DEFAULT_TINT without one). `accent` is the most
 * vibrant bucket holding at least 2 % of the coloured pixels.
 */
export function dominantColors(pixels: Uint8ClampedArray, seed?: string): CoverColors {
  const buckets = new Map<number, Bucket>();
  const usable = pixels.length - (pixels.length % 4);
  let kept = 0;
  for (let i = 0; i < usable; i += 4) {
    const r = pixels[i]!;
    const g = pixels[i + 1]!;
    const b = pixels[i + 2]!;
    // Ignore near-black and near-white pixels (plan Task 15, Step 1).
    if (Math.max(r, g, b) < 24) continue;
    if (Math.min(r, g, b) > 235) continue;
    kept++;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.count++;
      bucket.r += r;
      bucket.g += g;
      bucket.b += b;
    } else {
      buckets.set(key, { count: 1, r, g, b });
    }
  }
  if (buckets.size === 0) return seed !== undefined ? placeholderTint(seed) : { ...DEFAULT_TINT };
  const all = Array.from(buckets.values());
  const colourful = all.filter((bk) => chroma(bk) >= GREY_CHROMA);
  const colourfulCount = colourful.reduce((n, bk) => n + bk.count, 0);
  if (colourfulCount < kept * 0.03) {
    return seed !== undefined ? placeholderTint(seed) : { ...DEFAULT_TINT };
  }
  const ranked = colourful.sort((a, b) => b.count - a.count);
  const primary = averageHex(ranked[0]!);
  const secondary = ranked.length > 1 ? averageHex(ranked[1]!) : DEFAULT_TINT.secondary;
  const floor = colourfulCount * 0.02;
  let best = ranked[0]!;
  for (const bk of ranked) if (bk.count >= floor && vibrancy(bk) > vibrancy(best)) best = bk;
  return { primary, secondary, accent: averageHex(best) };
}

function avg(bk: Bucket): [number, number, number] {
  return [bk.r / bk.count, bk.g / bk.count, bk.b / bk.count];
}

function chroma(bk: Bucket): number {
  const [r, g, b] = avg(bk);
  return Math.max(r, g, b) - Math.min(r, g, b);
}

/** HSV saturation × value: a bright saturated swatch scores highest. */
function vibrancy(bk: Bucket): number {
  const [r, g, b] = avg(bk);
  const max = Math.max(r, g, b);
  if (max === 0) return 0;
  return ((max - Math.min(r, g, b)) / max) * (max / 255);
}

function averageHex(bucket: Bucket): string {
  const [r, g, b] = avg(bucket);
  return rgbHex(r, g, b);
}

function rgbHex(r: number, g: number, b: number): string {
  return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function to2(v: number): string {
  return Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0');
}

// ------------------------------------------------------------------ colour maths (plan 1.2 Task 11)

function hexRgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return [h, s, l];
}

function hslHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] =
    h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return rgbHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

function luminance(hex: string): number {
  const lin = (v: number): number => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const [r, g, b] = hexRgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const TEXT_LIGHT = '#ffffff';
const TEXT_DARK = '#14121f';

/**
 * A background tint: the hue kept, saturation clamped to 35–70 % and
 * lightness to 18–30 %, then darkened until white text keeps 4.5:1.
 */
export function adjustTint(hex: string): string {
  const [h, s0, l0] = rgbToHsl(...hexRgb(hex));
  const s = Math.min(0.7, Math.max(0.35, s0));
  let l = Math.min(0.3, Math.max(0.18, l0));
  let out = hslHex(h, s, l);
  while (contrastRatio(TEXT_LIGHT, out) < 4.5 && l > 0.05) {
    l -= 0.01;
    out = hslHex(h, s, l);
  }
  return out;
}

/** The accent: vivid (saturation 55–90 %, lightness 55–70 %), lightened until dark text keeps 4.5:1. */
export function adjustAccent(hex: string): string {
  const [h, s0, l0] = rgbToHsl(...hexRgb(hex));
  const s = Math.min(0.9, Math.max(0.55, s0));
  let l = Math.min(0.7, Math.max(0.55, l0));
  let out = hslHex(h, s, l);
  while (contrastRatio(TEXT_DARK, out) < 4.5 && l < 0.95) {
    l += 0.01;
    out = hslHex(h, s, l);
  }
  return out;
}

export interface Tint {
  tint1: string;
  tint2: string;
  accent: string;
  /** Text on the background tints. */
  on: string;
  /** Text on the accent (the play button). */
  accentOn: string;
}

function pickText(...backgrounds: string[]): string {
  const worst = (text: string): number => Math.min(...backgrounds.map((bg) => contrastRatio(text, bg)));
  return worst(TEXT_LIGHT) >= worst(TEXT_DARK) ? TEXT_LIGHT : TEXT_DARK;
}

/** Adjusted, contrast-checked tint for a cover's swatches. */
export function tintFromColors(c: CoverColors): Tint {
  const tint1 = adjustTint(c.primary);
  const tint2 = adjustTint(c.secondary);
  const accent = adjustAccent(c.accent);
  return { tint1, tint2, accent, on: pickText(tint1, tint2), accentOn: pickText(accent) };
}

/** The placeholder's hues as a tint (greyscale covers and books without one). */
export function placeholderTint(seed: string): CoverColors {
  const [h1, h2] = placeholderHues(seed);
  return { primary: hslHex(h1, 0.42, 0.4), secondary: hslHex(h2, 0.55, 0.22), accent: hslHex(h1, 0.7, 0.6) };
}

/** Publishes the tint on `:root`; invalid colors fall back to the default per slot. */
export function applyTint(c: { primary: string; secondary: string; accent?: string }): void {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  const t = tintFromColors({
    primary: HEX6_RE.test(c.primary) ? c.primary : DEFAULT_TINT.primary,
    secondary: HEX6_RE.test(c.secondary) ? c.secondary : DEFAULT_TINT.secondary,
    accent: c.accent && HEX6_RE.test(c.accent) ? c.accent : DEFAULT_TINT.accent,
  });
  style.setProperty('--tint-1', t.tint1);
  style.setProperty('--tint-2', t.tint2);
  style.setProperty('--tint-accent', t.accent);
  style.setProperty('--tint-on', t.on);
  style.setProperty('--tint-accent-on', t.accentOn);
}

/** Plan 1.3 Task 0: publishes the book tint as --book-* on :root (player-scoped). */
export function applyBookTint(c: { primary: string; secondary: string; accent?: string }): void {
  if (typeof document === 'undefined') return;
  const style = document.documentElement.style;
  const t = tintFromColors({
    primary: HEX6_RE.test(c.primary) ? c.primary : DEFAULT_TINT.primary,
    secondary: HEX6_RE.test(c.secondary) ? c.secondary : DEFAULT_TINT.secondary,
    accent: c.accent && HEX6_RE.test(c.accent) ? c.accent : DEFAULT_TINT.accent,
  });
  style.setProperty('--book-tint-1', t.tint1);
  style.setProperty('--book-tint-2', t.tint2);
  style.setProperty('--book-accent', t.accent);
  style.setProperty('--book-on', t.on);
  style.setProperty('--book-accent-on', t.accentOn);
}

/** Plan 1.3 Task 0: extracts tint from a cover Blob into --book-* variables. */
export async function applyBookTintFromBlob(blob: Blob, seed?: string): Promise<void> {
  const colors = await colorsOfBlob(blob, seed);
  if (colors) applyBookTint(colors);
}

/** Null when they can't be told; it never throws, as tinting is cosmetic. */
async function colorsOfBlob(blob: Blob, seed?: string): Promise<CoverColors | null> {
  try {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return null;
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(32, 32);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0, 32, 32);
    bitmap.close();
    return dominantColors(ctx.getImageData(0, 0, 32, 32).data, seed);
  } catch {
    return null;
  }
}

/** Plan 3.3: the colours the player shows for a cover, for Android's widget. */
export async function tintOfBlob(blob: Blob, seed?: string): Promise<Tint | null> {
  const colors = await colorsOfBlob(blob, seed);
  return colors && tintFromColors(colors);
}

/**
 * Extracts the tint from a cover Blob (downscaled to 32×32); a no-op when
 * `createImageBitmap` / `OffscreenCanvas` are unavailable. Never throws —
 * tinting is cosmetic. `seed` (the book id) picks the fallback hue for a
 * greyscale cover.
 */
export async function applyTintFromBlob(blob: Blob, seed?: string): Promise<void> {
  try {
    if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return;
    const bitmap = await createImageBitmap(blob);
    const canvas = new OffscreenCanvas(32, 32);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(bitmap, 0, 0, 32, 32);
    bitmap.close();
    const { data } = ctx.getImageData(0, 0, 32, 32);
    applyTint(dominantColors(data, seed));
  } catch {
    // Tinting is cosmetic; ignore decode failures.
  }
}

function placeholderHues(seed: string): [number, number] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const h1 = ((h % 360) + 360) % 360;
  const h2 = ((Math.imul(h ^ (h >>> 15), 2246822507) % 360) + 360) % 360;
  return [h1, h2];
}

/** Deterministic two-stop gradient seeded by a string (A8: no-cover placeholders). */
export function placeholderGradient(seed: string): string {
  const [h1, h2] = placeholderHues(seed);
  return `linear-gradient(140deg, hsl(${h1} 42% 40%), hsl(${h2} 55% 22%))`;
}
