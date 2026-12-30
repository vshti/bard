/**
 * How long an MP3 is that doesn't say so. Most of these have one bit rate, and then the size tells. Else the length is
 * worked out from pieces all over the file, as reading all of it would take too long.
 */
import type { RangeReader } from './rangeReader';
import type { Uneven } from './uneven';

export interface Mp3Length {
  durationMs: number;
  uneven?: Uneven;
}

interface Frame {
  bytes: number;
  ms: number;
  bitrate: number;
}

const V1 = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const V2 = [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES = [44_100, 48_000, 32_000];

/** One piece, to see whether the bit rate is the same there. */
const LOOK_BYTES = 16 * 1024;
/** One piece, when it isn't. */
const PIECE_BYTES = 64 * 1024;
/** So at most 3 MB of a file are read. One of up to that size is read whole. */
const MOST_STEPS = 48;

/** Layer III only; null for anything else, also a free bit rate. */
function frameAt(d: Uint8Array, i: number): Frame | null {
  if (i + 4 > d.length || d[i] !== 0xff || (d[i + 1]! & 0xe0) !== 0xe0) return null;
  const version = (d[i + 1]! >> 3) & 3; // 0 = MPEG 2.5, 2 = MPEG 2, 3 = MPEG 1
  const bitrateIndex = d[i + 2]! >> 4;
  const rateIndex = (d[i + 2]! >> 2) & 3;
  if (version === 1 || ((d[i + 1]! >> 1) & 3) !== 1 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const isV1 = version === 3;
  const bitrate = (isV1 ? V1 : V2)[bitrateIndex - 1]! * 1000;
  const sampleRate = RATES[rateIndex]! / (isV1 ? 1 : version === 2 ? 2 : 4);
  const samples = isV1 ? 1152 : 576;
  const bytes = Math.floor(((samples / 8) * bitrate) / sampleRate) + ((d[i + 2]! >> 1) & 1);
  return { bytes, ms: (samples / sampleRate) * 1000, bitrate };
}

/** The frames in a piece of a file. Its start is anywhere, so three in a row are a sign that these are some. */
function framesIn(d: Uint8Array): Frame[] {
  for (let start = 0; start < d.length; start++) {
    const frames: Frame[] = [];
    let i = start;
    for (let f = frameAt(d, i); f; f = frameAt(d, i)) {
      frames.push(f);
      i += f.bytes;
    }
    if (frames.length >= 3 || (frames.length > 0 && i >= d.length)) return frames;
  }
  return [];
}

/** Where the sound begins: after an ID3v2 tag, if there is one. Null: the file ends before that. */
async function soundStart(reader: RangeReader): Promise<number | null> {
  const d = await reader.read(0, 10);
  if (!(d.length >= 3 && d[0] === 0x49 && d[1] === 0x44 && d[2] === 0x33)) return 0;
  if (d.length < 10) return null;
  const size = ((d[6]! & 0x7f) << 21) | ((d[7]! & 0x7f) << 14) | ((d[8]! & 0x7f) << 7) | (d[9]! & 0x7f);
  return 10 + size + (d[5]! & 0x10 ? 10 : 0);
}

/** Whether the first frame is one that says how many there are, and of how many bytes: the parser needs both. */
function saysLength(d: Uint8Array): boolean {
  const text = String.fromCharCode(...d.subarray(0, 200));
  const at = text.search(/Xing|Info/);
  return at >= 0 ? (d[at + 7]! & 3) === 3 : text.includes('VBRI');
}

/** Null when it isn't an MP3 that can be read. `'told'`: the file says it itself. */
export async function mp3Length(reader: RangeReader): Promise<Mp3Length | 'told' | null> {
  const start = await soundStart(reader);
  if (start === null) return null;
  const head = await reader.read(start, LOOK_BYTES);
  const first = frameAt(head, 0);
  if (!first) return null;
  if (saysLength(head)) return 'told';
  const total = reader.size - start;
  const guessMs = Math.round((total * 8000) / first.bitrate);
  const pieceAt = (offset: number, length: number): Promise<Uint8Array> => (reader.readOnly ?? reader.read).call(reader, start + Math.max(0, Math.floor(offset)), length);
  const isEven = (frames: Frame[]): boolean => frames.every((f) => f.bitrate === first.bitrate);
  if (isEven(framesIn(head))) {
    const looks = [0.25, 0.5, 0.75].map((share) => pieceAt(total * share, LOOK_BYTES).then(framesIn));
    if ((await Promise.all(looks)).every(isEven)) return { durationMs: guessMs };
  }

  const steps = Math.min(MOST_STEPS, Math.ceil(total / PIECE_BYTES));
  const width = total / steps;
  /** How many ms one byte lasts, in each step. */
  const paces: Array<number | null> = [];
  for (let i = 0; i < steps; i++) {
    const length = Math.min(PIECE_BYTES, Math.ceil(width));
    const frames = framesIn(await pieceAt(i * width + (width - length) / 2, length));
    const bytes = frames.reduce((sum, f) => sum + f.bytes, 0);
    paces.push(bytes > 0 ? frames.reduce((sum, f) => sum + f.ms, 0) / bytes : null);
  }
  const known = paces.filter((p) => p !== null);
  if (known.length === 0) return { durationMs: guessMs };
  const usual = known.reduce((sum, p) => sum + p, 0) / known.length;
  /** The time at the end of each step. */
  const ends: number[] = [];
  for (const pace of paces) ends.push((ends.at(-1) ?? 0) + (pace ?? usual) * width);
  const lengthMs = ends.at(-1)!;
  const at: number[] = [];
  for (let k = 1, i = 0; k < steps; k++) {
    const time = (k / steps) * lengthMs;
    while (ends[i]! < time) i++;
    const from = ends[i - 1] ?? 0;
    at.push(Math.round(((i + (time - from) / (ends[i]! - from)) / steps) * 1e5) / 1e5);
  }
  const durationMs = Math.round(lengthMs);
  return { durationMs, uneven: { durationMs, guessMs, at } };
}
