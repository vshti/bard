// @vitest-environment jsdom
/** Which pictures of a book are shown together, and where they are in it. */
import { describe, expect, it } from 'vitest';
import { bodyOf } from '../../../src/core/reading/bookText';
import { NotOnDeviceError, type EbookFiles } from '../../../src/core/reading/ebookFiles';
import { findPictures, isOrnament, pictureBlob } from '../../../src/core/reading/pictures';
import { countUnits, rangeAt } from '../../../src/core/reading/units';

const page = (body: string): string => `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:xlink="http://www.w3.org/1999/xlink"><body>${body}</body></html>`;
const never = new AbortController().signal;
const long = `<p>${'x'.repeat(5000)}</p>`;

function book(texts: Record<string, string | Error>, images: Record<string, number> = {}) {
  const files = {
    has: (p: string) => p in texts || p in images,
    size: (p: string) => images[p] ?? 0,
    text: async (p: string) => {
      const t = texts[p]!;
      if (typeof t !== 'string') throw t;
      return t;
    },
    blob: async (p: string, type?: string) => new Blob([p], { type }),
  } as unknown as EbookFiles;
  const chapters = Object.entries(texts).map(([path, t]) => ({ path, units: typeof t === 'string' ? countUnits(bodyOf(t, path)) : 1 }));
  return { files, find: (cover: string | null = null) => findPictures(files, chapters, cover, never) };
}

describe('the pictures of a book', () => {
  it('in reading order, each with its place, from the folder of its chapter', async () => {
    const text = page(`<p>One</p><div><img src="../img/a%20map.jpg" alt="The coast"/></div><p>two</p>`);
    const { find } = book({ 'text/a.xhtml': text, 'text/b.xhtml': page('<p><img src="b.png"/></p>') }, { 'img/a map.jpg': 9000, 'text/b.png': 9000 });
    const { pictures } = await find();
    expect(pictures.map((p) => [p.name, p.source, p.place.chapter])).toEqual([['The coast', { path: 'img/a map.jpg' }, 0], ['', { path: 'text/b.png' }, 1]]);
    const { startContainer, startOffset } = rangeAt(bodyOf(text, 'text/a.xhtml'), pictures[0]!.place.unit);
    expect((startContainer.childNodes[startOffset] as Element).localName).toBe('img');
  });

  it('without the cover, ornaments, tiny files and what the book lacks; one that comes twice counts once', async () => {
    const orn = '<img src="orn.png"/>';
    const { find } = book(
      { a: page(`<img src="cover.jpg"/>${orn}<img src="map.jpg"/><img src="gone.jpg"/><img src="dot.png"/>`), b: page(orn), c: page(`${orn}<img src="map.jpg"/><img src="small.svg"/>`) },
      { 'cover.jpg': 9000, 'orn.png': 9000, 'map.jpg': 9000, 'dot.png': 200, 'small.svg': 200 },
    );
    expect((await find('cover.jpg')).pictures.map((p) => [p.source, p.place.chapter])).toEqual([[{ path: 'map.jpg' }, 0], [{ path: 'small.svg' }, 2]]);
  });

  it('is called by its caption first, and by no name that says nothing', async () => {
    const { find } = book(
      { a: page('<figure><img src="1.jpg" alt="Image"/><figcaption>The  old\n mill</figcaption></figure><img src="2.jpg" alt="fig-12.jpg"/><img src="3.jpg" alt="Picture 3" title="The bay"/><img src="4.jpg" alt="Map"/>') },
      { '1.jpg': 9000, '2.jpg': 9000, '3.jpg': 9000, '4.jpg': 9000 },
    );
    expect((await find()).pictures.map((p) => p.name)).toEqual(['The old mill', '', 'The bay', 'Map']);
  });

  it('a photo in a frame is the photo; a drawing brings its photos with it', async () => {
    const svg = (inner: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9"><title>Plan</title>${inner}</svg>`;
    const image = '<image xlink:href="../img/a.jpg"/>';
    const { files, find } = book({ 'text/a': page(svg(image) + svg(`${image}<path d="M0 0"/>`)) }, { 'img/a.jpg': 9000 });
    const [photo, drawing] = (await find()).pictures;
    expect(photo!.source).toEqual({ path: 'img/a.jpg' });
    expect(drawing!.name).toBe('Plan');
    const blob = await pictureBlob(files, drawing!.source as never);
    expect(blob.type).toBe('image/svg+xml');
    const text = await new Promise((done) => Object.assign(new FileReader(), { onload(this: FileReader) { done(this.result); } }).readAsText(blob));
    expect(text).toContain(`data:image/jpeg;base64,${btoa('img/a.jpg')}`);
    expect(text).not.toContain('../img');
  });

  it('knows where the story begins, and counts chapters that are not here', async () => {
    const maps = '<img src="1.jpg"/>'.repeat(9);
    const { find } = book({ title: page('Title'), maps: page(maps), away: new NotOnDeviceError(), story: page(long), more: page(long) });
    expect(await find()).toMatchObject({ firstChapter: 3, notHere: 1 });
    expect((await book({ a: page('short') }).find()).firstChapter).toBe(0);
  });

  it('stops when the book is closed', async () => {
    const stop = new AbortController();
    stop.abort();
    await expect(findPictures(book({ a: page('a') }).files, [{ path: 'a', units: 1 }], null, stop.signal)).rejects.toThrow();
  });

  it('tells a line between two scenes from a map', () => {
    expect([isOrnament(600, 40), isOrnament(1200, 100), isOrnament(600, 800), isOrnament(1600, 500)]).toEqual([true, true, false, false]);
  });
});
