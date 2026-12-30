/** The user's own picture behind Home's book: how much of the page's black its text needs under it. */

const SIDE = 48;
/** The luminance on which Home's text can be read well (`coverGlow`), with room for detail that the small copy has lost. */
const BRIGHTEST = 0.13;
/** Also a dark picture has light spots. */
const LEAST = 0.3;

const luminance = (r: number, g: number, b: number): number => {
  const [x, y, z] = [r, g, b].map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * x + 0.7152 * y + 0.0722 * z;
};

/** 0 to 1: the opacity of black over the picture, by its brighter parts. */
export function shadeFor(pixels: Uint8ClampedArray): number {
  const all: Array<[number, number, number]> = [];
  for (let i = 0; i + 3 < pixels.length; i += 4) all.push([pixels[i]! / 255, pixels[i + 1]! / 255, pixels[i + 2]! / 255]);
  const bright = all.map((rgb) => ({ rgb, l: luminance(...rgb) })).sort((a, b) => a.l - b.l)[Math.floor(all.length * 0.95)];
  if (!bright) return LEAST;
  const [r, g, b] = bright.rgb;
  let shade = LEAST;
  while (shade < 0.9 && luminance(r * (1 - shade), g * (1 - shade), b * (1 - shade)) > BRIGHTEST) shade += 0.02;
  return Math.round(shade * 100) / 100;
}

/** Enough for any picture when the browser can't tell. Never rejects. */
export async function shadeOf(picture: Blob): Promise<number> {
  try {
    const bitmap = await createImageBitmap(picture, { resizeWidth: SIDE, resizeHeight: SIDE, resizeQuality: 'medium' });
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = SIDE;
    const g = canvas.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    return shadeFor(g.getImageData(0, 0, SIDE, SIDE).data);
  } catch {
    return 0.65;
  }
}
