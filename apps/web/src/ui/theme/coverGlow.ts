/**
 * Plan 10: the colours that stand out on a cover, for the light behind Home's book.
 *
 * Every pixel counts by how colourful it is, so black, white, grey and pale
 * parts say little. The hues that gather most lead, each with the mean of its
 * own pixels. A cover without colour gives its grey: nothing is made up.
 */

/** This far apart (degrees), two colours are different ones. */
const APART = 38;
/** What gathers around a hue belongs to it. */
const NEAR = 24;
const MOST = 3;
/** A further colour has at least this part of the first one's weight. */
const ENOUGH = 0.12;
/** Mean chroma (0 to 1) under which a cover has no colour. */
const COLOURLESS = 0.012;
/** Less chroma than this is grey, or dust of the JPEG. */
const GREY = 0.1;

/** The luminance on which Home's text can still be read well. */
const BRIGHTEST = 0.17;

const SIDE = 48;

/** One to three colours, `#rrggbb`, the strongest first. */
export function glowColors(pixels: Uint8ClampedArray): string[] {
  const hues = Array.from({ length: 360 }, () => [0, 0, 0, 0] as [number, number, number, number]); // weight, r, g, b
  let grey = 0;
  let seen = 0;
  let total = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3]! < 128) continue;
    const [r, g, b] = [pixels[i]! / 255, pixels[i + 1]! / 255, pixels[i + 2]! / 255];
    const max = Math.max(r, g, b);
    const chroma = max - Math.min(r, g, b);
    seen++;
    grey += (r + g + b) / 3;
    if (chroma < GREY) continue;
    const hue = (60 * (max === r ? (g - b) / chroma : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4) + 360) % 360;
    const weight = chroma ** 1.5;
    const at = hues[Math.floor(hue) % 360]!;
    at[0] += weight;
    at[1] += r * weight;
    at[2] += g * weight;
    at[3] += b * weight;
    total += weight;
  }
  if (!seen || total / seen < COLOURLESS) return [hex(...tone(0, 0, seen ? grey / seen : 0.3))];

  const found: Array<{ hue: number; weight: number; colour: string }> = [];
  while (found.length < MOST) {
    let best = { hue: 0, weight: 0 };
    for (let hue = 0; hue < 360; hue++) {
      if (found.some((f) => apart(f.hue, hue) < APART)) continue;
      let weight = 0;
      for (let d = -NEAR; d <= NEAR; d++) weight += hues[(hue + d + 360) % 360]![0] * (1 - Math.abs(d) / (NEAR + 1));
      if (weight > best.weight) best = { hue, weight };
    }
    if (best.weight <= (found[0]?.weight ?? 0) * ENOUGH) break;
    const sum = [0, 0, 0, 0];
    for (let d = -NEAR; d <= NEAR; d++) hues[(best.hue + d + 360) % 360]!.forEach((v, k) => (sum[k]! += v));
    const [w, r, g, b] = sum as [number, number, number, number];
    found.push({ ...best, colour: hex(...toned(r / w, g / w, b / w)) });
  }
  return found.map((f) => f.colour);
}

const apart = (a: number, b: number): number => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));

/** Its own hue, deep enough for white text and light enough to be seen on black. */
function toned(r: number, g: number, b: number): [number, number, number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  const s = d / (1 - Math.abs(2 * l - 1) || 1);
  const hue = 60 * (max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  return tone((hue + 360) % 360, Math.min(0.85, Math.max(0.4, s)), l);
}

function tone(h: number, s: number, light: number): [number, number, number] {
  const at = (l: number): [number, number, number] => {
    const part = (n: number): number => {
      const k = (n + h / 30) % 12;
      return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    };
    return [part(0), part(8), part(4)];
  };
  let l = Math.min(0.44, Math.max(0.3, light));
  while (luminance(at(l)) > BRIGHTEST) l -= 0.01; // a green or a yellow is much brighter than a blue
  return at(l);
}

const luminance = (rgb: number[]): number => {
  const [r, g, b] = rgb.map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const hex = (...rgb: number[]): string => `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;

/** Null when the browser can't tell. Never rejects. */
export async function glowOf(url: string): Promise<string[] | null> {
  try {
    const image = await (await fetch(url)).blob();
    const bitmap = await createImageBitmap(image, { resizeWidth: SIDE, resizeHeight: SIDE, resizeQuality: 'medium' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIDE;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    if (!g) return null;
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    return glowColors(g.getImageData(0, 0, SIDE, SIDE).data);
  } catch {
    return null;
  }
}
