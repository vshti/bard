/**
 * A QR code of a text (ISO 18004): bytes, with the middle kind of error correction ("M", 15 % of it may be unreadable).
 * Only as large as Bard needs: up to 412 bytes.
 */

/** By version, from 1: the codewords for errors in each block, and how many blocks. */
const CHECK = [10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24];
const BLOCKS = [1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10];
const MOST = CHECK.length;

/** All codewords of a version: its modules without the patterns. */
function room(version: number): number {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const n = Math.floor(version / 7) + 2;
    bits -= (25 * n - 10) * n - 55;
    if (version >= 7) bits -= 36;
  }
  return bits >> 3;
}

/** In the field of 256 that QR codes count in. */
function times(a: number, b: number): number {
  let product = 0;
  for (let i = 7; i >= 0; i--) {
    product = (product << 1) ^ ((product >> 7) * 0x11d);
    product ^= ((b >> i) & 1) * a;
  }
  return product;
}

/** The codewords for errors of one block (Reed-Solomon). */
function checkOf(data: number[], count: number): number[] {
  const divisor = new Array<number>(count).fill(0);
  divisor[count - 1] = 1;
  let root = 1;
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < count; j++) divisor[j] = times(divisor[j]!, root) ^ (divisor[j + 1] ?? 0);
    root = times(root, 2);
  }
  const rest = new Array<number>(count).fill(0);
  for (const byte of data) {
    const factor = byte ^ rest.shift()!;
    rest.push(0);
    divisor.forEach((d, i) => (rest[i]! ^= times(d, factor)));
  }
  return rest;
}

/** What is written: how long the text is, the text, and the codewords for errors, block after block. */
function wordsOf(bytes: Uint8Array, version: number): number[] {
  const blocks = BLOCKS[version - 1]!;
  const check = CHECK[version - 1]!;
  const all = room(version);
  const capacity = all - blocks * check;
  const bits: number[] = [];
  const put = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  put(4, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  const short = blocks - (all % blocks);
  const size = Math.floor(all / blocks) - check;
  const parts: number[][] = [];
  const checks: number[][] = [];
  for (let i = 0, at = 0; i < blocks; i++) {
    const part = data.slice(at, (at += size + (i < short ? 0 : 1)));
    parts.push(part);
    checks.push(checkOf(part, check));
  }
  const words: number[] = [];
  for (let i = 0; i <= size; i++) for (const p of parts) if (i < p.length) words.push(p[i]!);
  for (let i = 0; i < check; i++) for (const c of checks) words.push(c[i]!);
  return words;
}

const MASKS: Array<(x: number, y: number) => boolean> = [
  (x, y) => (x + y) % 2 === 0,
  (_, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** How hard it is to read, by the standard's four rules: of the eight masks the best one is taken. */
function hardness(rows: boolean[][]): number {
  const n = rows.length;
  let sum = 0;
  let dark = 0;
  const lines = [...rows, ...rows.map((_, x) => rows.map((row) => row[x]!))];
  for (const line of lines) {
    for (let i = 0, run = 1; i < n; i++) {
      if (i + 1 < n && line[i] === line[i + 1]) run++;
      else {
        if (run >= 5) sum += run - 2;
        run = 1;
      }
    }
    // As the corner of a code, with four light ones beside it.
    const text = line.map(Number).join('');
    for (let i = 0; i + 11 <= n; i++) if (text.startsWith('10111010000', i) || text.startsWith('00001011101', i)) sum += 40;
  }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (rows[y]![x]) dark++;
      if (x + 1 < n && y + 1 < n && rows[y]![x] === rows[y]![x + 1] && rows[y]![x] === rows[y + 1]![x] && rows[y]![x] === rows[y + 1]![x + 1]) sum += 3;
    }
  return sum + Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
}

/** Its rows, true for dark. It needs four light modules around it. Throws when the text is too long. */
export function qrOf(text: string): boolean[][] {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= MOST && (room(version) - BLOCKS[version - 1]! * CHECK[version - 1]!) * 8 < 4 + (version < 10 ? 8 : 16) + bytes.length * 8) version++;
  if (version > MOST) throw new Error('This text is too long for a QR code.');
  const n = version * 4 + 17;
  const rows = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const fixed = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const set = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || y < 0 || x >= n || y >= n) return;
    rows[y]![x] = dark;
    fixed[y]![x] = true;
  };

  for (let i = 0; i < n; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]] as const)
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const far = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, far !== 2 && far !== 4);
      }
  if (version > 1) {
    const count = Math.floor(version / 7) + 2;
    const step = Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2;
    const at = [6, ...Array.from({ length: count - 1 }, (_, i) => n - 7 - i * step).reverse()];
    for (const cy of at)
      for (const cx of at) {
        if ((cx === 6 && cy === 6) || (cx === 6 && cy === n - 7) || (cx === n - 7 && cy === 6)) continue;
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
  }
  if (version >= 7) {
    let rest = version;
    for (let i = 0; i < 12; i++) rest = (rest << 1) ^ ((rest >> 11) * 0x1f25);
    const bits = (version << 12) | rest;
    for (let i = 0; i < 18; i++) {
      const [a, b] = [n - 11 + (i % 3), Math.floor(i / 3)];
      set(a, b, ((bits >> i) & 1) === 1);
      set(b, a, ((bits >> i) & 1) === 1);
    }
  }
  /** Which mask it is, beside the corners, twice. "M" is 0 there. */
  const format = (mask: number): void => {
    let rest = mask;
    for (let i = 0; i < 10; i++) rest = (rest << 1) ^ ((rest >> 9) * 0x537);
    const bits = ((mask << 10) | rest) ^ 0x5412;
    const bit = (i: number): boolean => ((bits >> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6));
    set(8, 8, bit(7));
    set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, n - 15 + i, bit(i));
    set(8, n - 8, true);
  };
  format(0);

  // Two columns at a time, from the right, up and down in turn.
  const words = wordsOf(bytes, version);
  let i = 0;
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? n - 1 - v : v;
        if (fixed[y]![x]) continue;
        rows[y]![x] = ((words[i >> 3] ?? 0) >> (7 - (i & 7)) & 1) === 1;
        i++;
      }
  }

  let best: { rows: boolean[][]; hard: number } | null = null;
  MASKS.forEach((mask, m) => {
    format(m);
    const masked = rows.map((row, y) => row.map((dark, x) => dark !== (!fixed[y]![x] && mask(x, y))));
    const hard = hardness(masked);
    if (!best || hard < best.hard) best = { rows: masked, hard };
  });
  return best!.rows;
}

/** One path of an SVG, a module for each unit, with the light edge in it. */
export function pathOf(rows: boolean[][]): { size: number; path: string } {
  const edge = 4;
  const path = rows.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x + edge} ${y + edge}h1v1h-1z`] : []))).join('');
  return { size: rows.length + 2 * edge, path };
}
