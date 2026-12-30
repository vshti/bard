/** MP3s of silence, frame by frame: MPEG-1 layer III, 44.1 kHz. */
const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
export const FRAME_MS = (1152 / 44_100) * 1000;

/** The first frame of a file that says how long it is. `flags`: 3 as usual, with the number of its frames and of its bytes. */
export function headFrame(kbps: number, word: string, flags = 3): Uint8Array {
  const frame = mp3Frame(kbps, word);
  frame[36 + 7] = flags;
  return frame;
}

/** `padded`: a byte longer, as some are to come to the bit rate. */
export function mp3Frame(kbps: number, text = '', padded = false): Uint8Array {
  const frame = new Uint8Array(Math.floor((144 * kbps * 1000) / 44_100) + Number(padded));
  frame.set([0xff, 0xfb, (KBPS.indexOf(kbps) << 4) | (Number(padded) << 1), 0xc4]);
  frame.set(new TextEncoder().encode(text), 36);
  return frame;
}

export function mp3Of(...runs: Array<[seconds: number, kbps: number]>): Uint8Array {
  const frames = runs.flatMap(([seconds, kbps]) => {
    const [short, long] = [mp3Frame(kbps), mp3Frame(kbps, '', true)];
    const missing = (144 * kbps * 1000) / 44_100 - short.length;
    let owed = 0;
    return Array.from({ length: Math.round((seconds * 1000) / FRAME_MS) }, () => {
      owed += missing;
      if (owed < 1) return short;
      owed--;
      return long;
    });
  });
  return joined(frames);
}

export function joined(pieces: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of pieces) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
