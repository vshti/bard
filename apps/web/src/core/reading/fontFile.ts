/** Plan 4.3.1: what a font file says of itself, read from its own tables. Every length in it can be a lie. */
export interface FontFacts {
  family: string;
  weight: number;
  italic: boolean;
  /** One file for all weights. */
  variable: boolean;
}

/** Drive takes files of 5 MB in one piece, and as text a font is a third larger. */
export const LARGEST_FONT = 3.5 * 1024 * 1024;
const MOST_TABLES = 200;
const NAME_LENGTH = 60;
/** Of a packed table; `name` and `OS/2` are far smaller. */
const LARGEST_TABLE = 1024 * 1024;

const tagAt = (v: DataView, at: number): string => String.fromCharCode(...[0, 1, 2, 3].map((i) => v.getUint8(at + i)));
const clean = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NAME_LENGTH);

async function unpacked(bytes: Uint8Array, length: number): Promise<Uint8Array | null> {
  if (length > LARGEST_TABLE) return null;
  const reader = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  const out = new Uint8Array(length);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return at === length ? out : null;
    if (at + value.length > length) return void reader.cancel(), null;
    out.set(value, at);
    at += value.length;
  }
}

/** The tables asked for, of a TTF, OTF or WOFF. */
async function tables(bytes: Uint8Array, wanted: string[]): Promise<Map<string, Uint8Array> | null> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = tagAt(v, 0);
  const isWoff = kind === 'wOFF';
  if (!isWoff && kind !== 'OTTO' && kind !== 'true' && v.getUint32(0) !== 0x00010000) return null;
  const count = v.getUint16(isWoff ? 12 : 4);
  if (count > MOST_TABLES) return null;
  const found = new Map<string, Uint8Array>();
  for (let i = 0; i < count; i++) {
    const at = isWoff ? 44 + i * 20 : 12 + i * 16;
    const tag = tagAt(v, at);
    if (!wanted.includes(tag)) continue;
    const from = v.getUint32(at + (isWoff ? 4 : 8));
    const packed = v.getUint32(at + (isWoff ? 8 : 12));
    const length = isWoff ? v.getUint32(at + 12) : packed;
    if (from + packed > bytes.length) return null;
    const table = bytes.subarray(from, from + packed);
    const whole = packed < length ? await unpacked(table, length) : table;
    if (whole) found.set(tag, whole);
  }
  return found;
}

function familyIn(table: Uint8Array): string | null {
  const v = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const count = v.getUint16(2);
  const texts = v.getUint16(4);
  let best: { rank: number; name: string } | null = null;
  for (let i = 0; i < count && 6 + (i + 1) * 12 <= table.length; i++) {
    const at = 6 + i * 12;
    const [platform, , language, id, length, offset] = [0, 2, 4, 6, 8, 10].map((o) => v.getUint16(at + o)) as [number, number, number, number, number, number];
    if (id !== 1 && id !== 16) continue;
    const from = texts + offset;
    if (from + length > table.length) continue;
    const raw = table.subarray(from, from + length);
    const isWide = platform === 0 || platform === 3;
    const name = clean(isWide ? new TextDecoder('utf-16be').decode(raw) : String.fromCharCode(...raw));
    // The family of all its weights before that of four, and English before others.
    const rank = (id === 16 ? 4 : 0) + (platform === 3 && language === 0x409 ? 2 : 0) + (isWide ? 1 : 0);
    if (name && (!best || rank > best.rank)) best = { rank, name };
  }
  return best?.name ?? null;
}

const WEIGHTS: Array<[RegExp, number]> = [
  [/thin|hairline/i, 100], [/extra-?light|ultra-?light/i, 200], [/light/i, 300], [/medium/i, 500], [/semi-?bold|demi/i, 600], [/extra-?bold|ultra-?bold/i, 800], [/black|heavy/i, 900], [/bold/i, 700],
];
/** WOFF2 is packed in a way that only the browser can read: its file's name has to do. */
function byFileName(fileName: string): FontFacts | null {
  const stem = fileName
    .replace(/\.[^.]*$/, '')
    .replace(/([a-z])(?=(?:Thin|Hairline|Extra|Ultra|Light|Regular|Medium|Semi|Demi|Bold|Black|Heavy|Italic|Oblique)(?:[A-Z_ -]|$))/, '$1-');
  const family = clean(stem.replace(/\[.*\]/, '').split(/[-_ ]+(?=(?:thin|hairline|extra|ultra|light|regular|normal|medium|semi|demi|bold|black|heavy|italic|oblique|variable|wght|\d{3})+(?:[-_ ]|$))/i)[0]!.replace(/_/g, ' '));
  if (!family) return null;
  const rest = stem.slice(family.length);
  return { family, weight: WEIGHTS.find(([word]) => word.test(rest))?.[1] ?? +(/(?:^|\D)([1-9]00)(?:\D|$)/.exec(rest)?.[1] ?? 400), italic: /italic|oblique/i.test(rest), variable: /variable|wght|\[/i.test(rest) };
}

/** Null: no font, or a broken one. */
export async function readFont(bytes: Uint8Array, fileName: string): Promise<FontFacts | null> {
  if (bytes.length < 48 || bytes.length > LARGEST_FONT) return null;
  try {
    if (String.fromCharCode(...bytes.subarray(0, 4)) === 'wOF2') return byFileName(fileName);
    const found = await tables(bytes, ['name', 'OS/2', 'head', 'fvar']);
    const family = found?.get('name') && familyIn(found.get('name')!);
    if (!found || !family) return null;
    const os2 = found.get('OS/2');
    const head = found.get('head');
    const said = os2 && os2.length >= 64 ? (os2[4]! << 8) | os2[5]! : 400;
    const italic = os2 && os2.length >= 64 ? (os2[63]! & 1) === 1 : !!head && head.length >= 46 && (head[45]! & 2) === 2;
    return { family, weight: Math.min(900, Math.max(100, Math.round(said / 100) * 100 || 400)), italic, variable: found.has('fvar') };
  } catch {
    return null; // cut off
  }
}
