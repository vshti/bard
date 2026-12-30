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
 * MP3 without a Xing/Info header gets its duration from its size and its bit
 * rates (`mp3.ts`).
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
import { mp3Length } from './mp3';
import type { RangeReader } from './rangeReader';
import type { Uneven } from './uneven';

export interface PartChapter {
  title: string;
  startMs: number;
}

export interface ProbeResult {
  durationMs: number | null;
  chapters: PartChapter[];
  tags: Partial<BookMeta>;
  cover?: { mime: string; data: Uint8Array };
  /** An MP3 that doesn't say its length, and whose bit rate changes. */
  uneven?: Uneven;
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
    let uneven: Uneven | undefined;
    if (ext === 'mp3') {
      // The parser goes by the first frames alone.
      const length = await mp3Length(reader);
      if (length && length !== 'told') ({ durationMs, uneven } = length);
    }
    const tags: Partial<BookMeta> = {};
    if (metadata.common.title) tags.title = metadata.common.title;
    if (metadata.common.artist) tags.author = metadata.common.artist;
    const result: ProbeResult = { durationMs, chapters, tags, ...(uneven ? { uneven } : {}) };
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
