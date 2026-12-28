/** An EPUB's timing files (plan 4.3 Task 1): which words are spoken when. Untrusted, like everything in it. */

/** One spoken piece. `endMs` is null when the file doesn't say. */
export interface Clip {
  /** The chapter's path, and the id of the element in it. */
  text: string;
  id: string;
  audio: string;
  beginMs: number;
  endMs: number | null;
}

/** An address in the file at `from`, as a name in the ZIP: without its `#`, not decoded. */
export function resolvePath(from: string, href: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const part of href.split('#')[0]!.split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

/** A path as it is in the ZIP, whichever way it was written. */
export function decodedPath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

const UNIT_MS: Record<string, number> = { h: 3_600_000, min: 60_000, s: 1000, ms: 1 };

/** A SMIL clock value: `h:mm:ss.f`, `mm:ss`, `5.5h`, `30min`, `12s`, `900ms`. */
export function clockMs(value: string): number | undefined {
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(value);
  if (clock) {
    const [, h = '0', m, s] = clock;
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  }
  const count = /^(\d+(?:\.\d+)?)(h|min|s|ms)?$/.exec(value);
  return count ? Math.round(Number(count[1]) * UNIT_MS[count[2] ?? 's']) : undefined;
}

/** No recording is as long: times stay whole numbers of 32 bits. */
const LONGEST_MS = 1000 * 3_600_000;

/** Pieces in the order they are written. A file that is damaged has none; a piece without its words, sound or times is left out. */
export function parseSmil(source: string, path: string): Clip[] {
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) return [];
  const clips: Clip[] = [];
  for (const par of Array.from(doc.getElementsByTagNameNS('*', 'par'))) {
    let text: string | null = null;
    let audio: Element | null = null;
    for (let el = par.firstElementChild; el; el = el.nextElementSibling) {
      if (el.localName === 'text') text ??= el.getAttribute('src');
      else if (el.localName === 'audio') audio ??= el;
    }
    const src = audio?.getAttribute('src');
    const hash = text?.indexOf('#') ?? -1;
    if (!text || hash < 0 || !audio || !src) continue;
    const beginMs = clockMs((audio.getAttribute('clipBegin') ?? '0').trim());
    const end = audio.getAttribute('clipEnd');
    const endMs = end === null ? null : clockMs(end.trim());
    if (beginMs === undefined || endMs === undefined || beginMs > LONGEST_MS || (endMs !== null && (endMs <= beginMs || endMs > LONGEST_MS))) continue;
    clips.push({
      text: decodedPath(resolvePath(path, text)),
      id: decodedPath(text.slice(hash + 1)),
      audio: decodedPath(resolvePath(path, src)),
      beginMs,
      endMs,
    });
  }
  return clips;
}
