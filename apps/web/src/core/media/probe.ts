/**
 * Range-based media probe (plan Task 6 + Addendum A5).
 *
 * Reads duration, chapters, basic tags and an optional cover from an audio
 * file through a `RangeReader` — never by downloading the whole file. The
 * parsing is music-metadata's `parseFromTokenizer` over a strtok3 tokenizer
 * that reads through the range reader (A5: subclassing the random-access base
 * exactly as strtok3's own `BufferTokenizer` does, which provides
 * `readBuffer`/`peekBuffer` at a position, `ignore(n)` that only advances the
 * position, `setPosition`, `supportsRandomAccess() === true` and `close()`).
 *
 * Chapter start times are converted to milliseconds using the units the
 * installed music-metadata documents in its `IChapter` typings:
 * `start / (timeScale ?? 1)` seconds (QuickTime chapters carry their chapter
 * track timescale, Nero chpl uses 10,000,000, ID3 CHAP uses seconds).
 *
 * MP3 without a Xing/Info header gets its duration estimated from the first
 * frame header: `(size - id3v2TagSize) * 8 / bitrate` (A5, Review Focus 5).
 *
 * Unparseable or truncated files resolve to `{ durationMs: null, chapters:
 * [], tags: {} }` instead of throwing — the library still shows the book
 * (spec §5 "Broken or missing metadata").
 */
import { parseFromTokenizer, selectCover } from 'music-metadata';
import {
  AbstractRandomAccessTokenizer,
  EndOfStreamError,
  type INormalizedReadChunkOptions,
  type IRandomAccessFileInfo,
} from 'strtok3';
import type { AudioExt, BookMeta } from '../types';
import type { RangeReader } from './rangeReader';

export interface PartChapter {
  title: string;
  startMs: number;
}

export interface ProbeResult {
  durationMs: number | null;
  chapters: PartChapter[];
  tags: Partial<BookMeta>;
  cover?: { mime: string; data: Uint8Array };
}

const MIME_BY_EXT: Record<AudioExt, string> = {
  mp3: 'audio/mpeg',
  m4b: 'audio/mp4',
  m4a: 'audio/mp4',
  aac: 'audio/mp4',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  flac: 'audio/flac',
};

/**
 * strtok3 random-access tokenizer over a RangeReader. Same shape as
 * strtok3's `BufferTokenizer`: only `fileInfo` and `readAt` are provided;
 * cursor bookkeeping, `ignore`, `setPosition` and `close` come from the base.
 * No read-ahead happens inside the tokenizer (A5).
 */
class RangeTokenizer extends AbstractRandomAccessTokenizer {
  fileInfo: IRandomAccessFileInfo;

  constructor(
    private readonly reader: RangeReader,
    mimeType: string,
  ) {
    super();
    this.fileInfo = { size: reader.size, mimeType };
  }

  protected async readAt(
    target: Uint8Array,
    options: INormalizedReadChunkOptions,
  ): Promise<number> {
    const data = await this.reader.read(options.position, options.length);
    const count = Math.min(data.length, options.length);
    target.set(data.subarray(0, count));
    if (count < options.length && !options.mayBeLess) {
      throw new EndOfStreamError();
    }
    return count;
  }
}

/**
 * Parses `reader` as audio of extension `ext`.
 *
 * Never throws: any parse failure yields the empty result above.
 */
export async function probe(reader: RangeReader, ext: AudioExt): Promise<ProbeResult> {
  const tokenizer = new RangeTokenizer(reader, MIME_BY_EXT[ext]);
  try {
    const metadata = await parseFromTokenizer(tokenizer, {
      duration: false,
      includeChapters: true,
      skipPostHeaders: true,
    });
    const chapters: PartChapter[] = (metadata.common.chapters ?? []).map((chapter) => ({
      title: chapter.title,
      startMs: Math.round((chapter.start / (chapter.timeScale ?? 1)) * 1000),
    }));
    let durationMs =
      metadata.format.duration != null ? Math.round(metadata.format.duration * 1000) : null;
    if (durationMs == null && ext === 'mp3') {
      durationMs = await estimateCbrDurationMs(reader);
    }
    const tags: Partial<BookMeta> = {};
    if (metadata.common.title) tags.title = metadata.common.title;
    if (metadata.common.artist) tags.author = metadata.common.artist;
    const result: ProbeResult = { durationMs, chapters, tags };
    const picture = selectCover(metadata.common.picture);
    if (picture) {
      result.cover = { mime: picture.format, data: new Uint8Array(picture.data) };
    }
    return result;
  } catch {
    return { durationMs: null, chapters: [], tags: {} };
  } finally {
    await tokenizer.close().catch(() => undefined);
  }
}

/**
 * A5 CBR fallback for MP3 without a Xing/Info header:
 * `(size - id3v2TagSize) * 8 / bitrate`, with the bitrate read from the first
 * MPEG frame header after the tag. Returns null when no valid frame header is
 * found (the caller keeps `durationMs: null` and the index estimates it, A6).
 */
async function estimateCbrDurationMs(reader: RangeReader): Promise<number | null> {
  const head = await reader.read(0, 10);
  let audioStart = 0;
  if (head.length >= 3 && head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    // ID3v2 tag: 10-byte header + synchsafe body size (+ optional footer).
    if (head.length < 10) return null;
    const synchsafe =
      ((head[6] & 0x7f) << 21) |
      ((head[7] & 0x7f) << 14) |
      ((head[8] & 0x7f) << 7) |
      (head[9] & 0x7f);
    audioStart = 10 + synchsafe + (head[5] & 0x10 ? 10 : 0);
  }
  const frame = await reader.read(audioStart, 4);
  const bitrate = frame.length >= 4 ? bitrateFromFrameHeader(frame) : null;
  if (bitrate == null) return null;
  return Math.round(((reader.size - audioStart) * 8) / bitrate);
}

/**
 * Bitrate in bits/s from a 4-byte MPEG frame header, or null when the header
 * is not a valid Layer III audio frame (free/invalid bitrate index, reserved
 * layer, or unknown MPEG version).
 */
function bitrateFromFrameHeader(header: Uint8Array): number | null {
  if (header[0] !== 0xff || (header[1] & 0xe0) !== 0xe0) return null;
  const versionBits = (header[1] >> 3) & 0x03; // 0 = MPEG 2.5, 2 = MPEG 2, 3 = MPEG 1
  const layerBits = (header[1] >> 1) & 0x03; // 1 = Layer III
  const bitrateIndex = (header[2] >> 4) & 0x0f;
  if (bitrateIndex === 0x00 || bitrateIndex === 0x0f) return null; // free / invalid
  if (layerBits !== 0x01) return null;
  if (versionBits === 0x03) {
    // MPEG-1 Layer III
    const table = [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
    return table[bitrateIndex - 1] * 1000;
  }
  if (versionBits === 0x02 || versionBits === 0x00) {
    // MPEG-2 / MPEG-2.5 Layer III
    const table = [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
    return table[bitrateIndex - 1] * 1000;
  }
  return null; // reserved version
}