/** The pictures of a book, such as its maps, each with its place in the text. */
import { decodedPath, resolvePath } from '../epub/smil';
import { bodyOf, idle } from './bookText';
import { NotOnDeviceError, type EbookFiles } from './ebookFiles';
import { PICTURE_UNITS, unitsBefore, type Chapter, type TextPlace } from './units';

export interface BookPicture {
  place: TextPlace;
  /** What the book calls it, or ''. */
  name: string;
  /** A file of the book, an address that holds the picture itself, or a drawing in the text of the chapter `from`. */
  source: { path: string } | { data: string } | { svg: string; from: string };
}
export interface FoundPictures {
  pictures: BookPicture[];
  /** What comes before this chapter is no part of the story yet: maps and lists that a reader is meant to see first. */
  firstChapter: number;
  /** So many chapters aren't on this device, so nobody looked there. */
  notHere: number;
}

/** A picture that comes as often as this is an ornament. */
const ORNAMENT_TIMES = 3;
/** A photo or a map takes more bytes than this. A drawing (SVG) can be small. */
const LEAST_BYTES = 3000;
/** Three pages of text: a title page or a list before the story has less. */
const STORY_UNITS = 4500;

const XLINK = 'http://www.w3.org/1999/xlink';
const MAY_HOLD = /<(?:[\w.-]+:)?(?:img|image|svg|video)\b/i;
/** Names that say nothing: "image", "Picture 3", "fig-12.jpg". */
const EMPTY_NAME = /^(?:(?:an?\s+)?(?:image|img|picture|pic|photo|illustration|graphic|figure|fig|art)[\s_.-]*\d*|\S+\.(?:jpe?g|png|gif|svg|webp|avif|bmp)|[\d\s_.-]*)$/i;

const line = (text: string | null | undefined): string => (text ?? '').replace(/\u00ad/g, '').replace(/\s+/g, ' ').trim().slice(0, 200);

function nameOf(el: Element): string {
  const inside = (name: string): string | null | undefined => [...el.children].find((c) => c.localName === name)?.textContent;
  const names = [el.closest('figure')?.querySelector('figcaption')?.textContent, el.getAttribute('alt'), el.getAttribute('title'), el.getAttribute('aria-label'), inside('title')];
  return names.map(line).find((n) => !EMPTY_NAME.test(n)) ?? '';
}

const hrefOf = (image: Element): string => image.getAttributeNS(XLINK, 'href') ?? image.getAttribute('href') ?? '';
const pathOf = (from: string, address: string): string => decodedPath(resolvePath(from, address));

function sourceOf(el: Element, from: string, files: Pick<EbookFiles, 'has'>): BookPicture['source'] | null {
  let address = el.getAttribute('src') ?? '';
  if (el.localName === 'svg') {
    const images = el.querySelectorAll('image');
    // Many books put a photo in a frame of its own. Anything else is drawn as it is.
    if (images.length !== 1 || el.querySelector('path,rect,circle,text,line,polyline,polygon,ellipse')) return { svg: new XMLSerializer().serializeToString(el), from };
    address = hrefOf(images[0]!);
  }
  if (/^data:/i.test(address)) return { data: address };
  const path = pathOf(from, address);
  return path && files.has(path) ? { path } : null;
}
const keyOf = (s: BookPicture['source']): string => ('path' in s ? s.path : 'data' in s ? s.data : s.svg);

/** All of them in reading order, each once, without the cover and the ornaments. Rejects with the signal's reason. */
export async function findPictures(files: EbookFiles, chapters: Chapter[], cover: string | null, signal: AbortSignal): Promise<FoundPictures> {
  const all: BookPicture[] = [];
  let firstChapter = -1;
  let notHere = 0;
  for (const [chapter, { path, units }] of chapters.entries()) {
    signal.throwIfAborted();
    let count = 0;
    try {
      const text = await files.text(path);
      // Most chapters have none, and needn't be read as a page.
      if (MAY_HOLD.test(text) || /\.svg$/i.test(path)) {
        // Only here: somebody waits for this, and a busy page can take half a second to be idle.
        await idle();
        signal.throwIfAborted();
        const body = bodyOf(text, path);
        for (const el of body.querySelectorAll('img,svg')) {
          if (el.parentElement?.closest('svg')) continue;
          count++;
          const source = sourceOf(el, path, files);
          const parent = el.parentNode!;
          if (source) all.push({ place: { chapter, unit: unitsBefore(body, parent, [...parent.childNodes].indexOf(el)) }, name: nameOf(el), source });
        }
      }
    } catch (err) {
      if (err instanceof NotOnDeviceError) notHere++; // the others can still be looked through
    }
    if (firstChapter < 0 && units - count * PICTURE_UNITS >= STORY_UNITS) firstChapter = chapter;
  }
  signal.throwIfAborted();
  const times = new Map<string, number>();
  for (const { source } of all) times.set(keyOf(source), (times.get(keyOf(source)) ?? 0) + 1);
  const seen = new Set<string>();
  const pictures = all.filter(({ source }) => {
    const key = keyOf(source);
    if (seen.has(key) || times.get(key)! >= ORNAMENT_TIMES) return false;
    seen.add(key);
    return !('path' in source) || (source.path !== cover && (/\.svg$/i.test(source.path) || files.size(source.path) >= LEAST_BYTES));
  });
  return { pictures, firstChapter: Math.max(0, firstChapter), notHere };
}

/** Lines between two scenes, and the first letters of chapters. */
export const isOrnament = (width: number, height: number): boolean => Math.min(width, height) < 80 || Math.max(width, height) > 6 * Math.min(width, height);

const typeOf = (path: string): string | undefined => (/\.svg$/i.test(path) ? 'image/svg+xml' : undefined);

/** The picture itself. A drawing takes the files it shows with it: from inside a picture nothing can be loaded. */
export async function pictureBlob(files: Pick<EbookFiles, 'blob'>, source: Exclude<BookPicture['source'], { data: string }>): Promise<Blob> {
  if ('path' in source) return files.blob(source.path, typeOf(source.path));
  const doc = new DOMParser().parseFromString(source.svg, 'image/svg+xml');
  for (const image of doc.querySelectorAll('image')) {
    const address = hrefOf(image);
    if (!address || /^data:/i.test(address)) continue;
    const path = pathOf(source.from, address);
    const data = await dataUrl(await files.blob(path, typeOf(path) ?? `image/${/\.(png|gif|webp|avif|bmp)$/i.exec(path)?.[1]?.toLowerCase() ?? 'jpeg'}`));
    image.removeAttribute('href');
    image.setAttributeNS(XLINK, 'xlink:href', data);
  }
  return new Blob([new XMLSerializer().serializeToString(doc)], { type: 'image/svg+xml' });
}
const dataUrl = (blob: Blob): Promise<string> =>
  new Promise((done, failed) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as string);
    reader.onerror = () => failed(reader.error);
    reader.readAsDataURL(blob);
  });
