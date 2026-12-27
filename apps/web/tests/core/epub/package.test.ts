/** Plan 4.1 Task 1: what an EPUB's package file says. */
import { describe, expect, it } from 'vitest';
import { readPackage } from '../../../src/core/epub/package';
import { BadZipError, openZip, type ZipFile } from '../../../src/core/epub/zip';
import { makeEpub, makeZip } from '../../../src/dev/makeEpub';

async function open(data: Uint8Array): Promise<ZipFile> {
  return openZip({ size: data.length, read: async (o, l) => data.slice(o, o + l) });
}

const container = (path: string): string =>
  `<?xml version="1.0"?><container><rootfiles><rootfile full-path="${path}"/></rootfiles></container>`;

const opf = (metadata = '', manifest = '', spine = ''): string =>
  `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">` +
  `<metadata>${metadata}</metadata><manifest>${manifest}</manifest><spine>${spine}</spine></package>`;

const item = (id: string, href: string, type: string, more = ''): string =>
  `<item id="${id}" href="${href}" media-type="${type}" ${more}/>`;

/** An EPUB with the package file in OEBPS/book and images in OEBPS/images. */
async function parsed(metadata = '', manifest = '', spine = '', more: Record<string, string> = {}) {
  const data = await makeZip({
    'META-INF/container.xml': container('OEBPS/book/content.opf'),
    'OEBPS/book/content.opf': opf(metadata, manifest, spine),
    'OEBPS/images/cover.jpg': 'jpg',
    'OEBPS/images/a.jpg': 'a',
    'OEBPS/images/b.jpg': 'b',
    'OEBPS/book/my cover.png': 'png',
    ...more,
  });
  return readPackage(await open(data));
}

const image = (id: string, name: string, more = ''): string => item(id, `../images/${name}`, 'image/jpeg', more);

describe('readPackage', () => {
  it('reads a book made with everything', async () => {
    const data = await makeEpub({
      title: 'Ships & "Sails" <1>',
      author: 'Ada Writer',
      series: ['The Sea', 2.5],
      cover: { mime: 'image/png', bytes: new Uint8Array([1, 2, 3]) },
      narrationMs: 3_723_400,
      opfPath: 'a/b/book.opf',
      deflate: true,
      pad: 1000,
    });
    const zip = await open(data);
    const pkg = await readPackage(zip);
    expect(pkg).toEqual({
      title: 'Ships & "Sails" <1>',
      author: 'Ada Writer',
      series: 'The Sea',
      seriesIndex: 2.5,
      coverPath: expect.any(String),
      coverMime: 'image/png',
      narrated: true,
      narrationMs: 3_723_400,
      protected: false,
    });
    expect(await zip.read(pkg.coverPath!)).toEqual(new Uint8Array([1, 2, 3]));
  });

  it('reads an EPUB 2 cover, a plain book, and a package file at the root', async () => {
    const data = await makeEpub({ title: 'Old', opfPath: 'content.opf', cover: { mime: 'image/jpeg', bytes: new Uint8Array([9]), epub2: true } });
    const pkg = await readPackage(await open(data));
    expect(pkg).toMatchObject({ title: 'Old', coverMime: 'image/jpeg', narrated: false, protected: false });
    expect(pkg.narrationMs).toBeUndefined();
  });

  it('keeps numbers and accented text as written', async () => {
    const pkg = await parsed(
      '<dc:title id="t">1984</dc:title><dc:creator>Ren&#233;e</dc:creator><dc:creator>007</dc:creator><dc:description>&amp;c.</dc:description>',
    );
    expect(pkg).toMatchObject({ title: '1984', author: 'Renée, 007', description: '&c.' });
  });

  it('reads a UTF-16 package file and prefixed element names', async () => {
    const xml = '<o:package xmlns:o="o"><o:metadata><dc:title>Wide</dc:title></o:metadata><o:manifest/></o:package>';
    const wide = new Uint8Array(2 + xml.length * 2);
    wide.set([0xff, 0xfe]);
    for (let i = 0; i < xml.length; i++) wide[2 + i * 2] = xml.charCodeAt(i);
    const data = await makeZip({ 'META-INF/container.xml': container('c.opf'), 'c.opf': wide });
    expect((await readPackage(await open(data))).title).toBe('Wide');
  });

  it.each([
    ['the cover-image property', image('cover', 'a.jpg') + image('x', 'b.jpg', 'properties="svg cover-image"'), '<meta name="cover" content="cover"/>', 'b.jpg'],
    ['the cover meta', image('cover', 'a.jpg') + image('x', 'b.jpg'), '<meta name="cover" content="x"/>', 'b.jpg'],
    ['an image with cover in its id', image('p', 'a.jpg') + image('My-Cover', 'b.jpg'), '', 'b.jpg'],
    ['an image with cover in its href', item('t', 'cover.xhtml', 'application/xhtml+xml') + image('p', 'a.jpg') + image('q', 'cover.jpg'), '<meta name="cover" content="t"/>', 'cover.jpg'],
  ])('takes %s', async (_, manifest, metadata, name) => {
    const pkg = await parsed(metadata, manifest);
    expect(pkg.coverPath).toBe(`OEBPS/images/${name}`);
    expect(pkg.coverMime).toBe('image/jpeg');
  });

  it('finds a percent-encoded cover, and none when there is none', async () => {
    const pkg = await parsed('', item('c', 'my%20cover.png', 'image/png', 'properties="cover-image"'));
    expect(pkg.coverPath).toBe('OEBPS/book/my%20cover.png');
    expect((await parsed('', image('p', 'a.jpg'))).coverPath).toBeUndefined();
    expect((await parsed('', image('cover', 'gone.jpg'))).coverPath).toBeUndefined();
  });

  it.each([
    ['belongs-to-collection', '<meta property="belongs-to-collection" id="c">Tides</meta><meta refines="#c" property="group-position">3</meta><meta name="calibre:series" content="Other"/>', 'Tides', 3],
    ['calibre', '<meta name="calibre:series" content="Tides"/><meta name="calibre:series_index" content="1.5"/>', 'Tides', 1.5],
    ['a series without a number', '<meta property="belongs-to-collection">Tides</meta>', 'Tides', undefined],
    ['no series', '<meta name="calibre:series_index" content="4"/>', undefined, undefined],
  ])('reads the series: %s', async (_, metadata, series, seriesIndex) => {
    const pkg = await parsed(metadata);
    expect(pkg.series).toBe(series);
    expect(pkg.seriesIndex).toBe(seriesIndex);
  });

  const narratedManifest =
    item('ch', 'ch.xhtml', 'application/xhtml+xml', 'media-overlay="s"') + item('s', 'ch.smil', 'application/smil+xml');

  it.each([
    ['1:02:03.5', 3_723_500],
    ['0:00:07', 7_000],
    ['02:03', 123_000],
    ['5.5h', 19_800_000],
    ['30min', 1_800_000],
    ['12s', 12_000],
    ['900ms', 900],
    ['45', 45_000],
    ['soon', undefined],
    [`${'9'.repeat(400)}h`, undefined],
  ])('reads the narration length %s', async (written, ms) => {
    const pkg = await parsed(
      `<meta property="media:duration" refines="#s">1s</meta><meta property="media:duration">${written}</meta>`,
      narratedManifest,
      '<itemref idref="ch"/>',
    );
    expect(pkg.narrated).toBe(true);
    expect(pkg.narrationMs).toBe(ms);
  });

  it('is not narrated without a spine item that has an existing SMIL item', async () => {
    const duration = '<meta property="media:duration">12s</meta>';
    for (const [manifest, spine] of [
      [item('ch', 'ch.xhtml', 'application/xhtml+xml'), '<itemref idref="ch"/>'],
      [item('ch', 'ch.xhtml', 'application/xhtml+xml', 'media-overlay="gone"'), '<itemref idref="ch"/>'],
      [narratedManifest, '<itemref idref="other"/>'],
    ]) {
      const pkg = await parsed(duration, manifest, spine);
      expect(pkg.narrated).toBe(false);
      expect(pkg.narrationMs).toBeUndefined();
    }
  });

  it('does not crawl on a package file with very many items', async () => {
    const n = 30_000;
    const manifest = Array.from({ length: n }, (_, i) => item(`i${i}`, 'a', 'b')).join('');
    const spine = `<itemref idref="i${n - 1}"/>`.repeat(n);
    expect((await parsed('', manifest, spine)).narrated).toBe(false);
  });

  const encryption = (algorithm: string): Record<string, string> => ({
    'META-INF/encryption.xml':
      '<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">' +
      `<enc:EncryptedData><enc:EncryptionMethod Algorithm="${algorithm}"/></enc:EncryptedData></encryption>`,
  });

  it('is protected by a foreign algorithm or a rights file, not by font hiding', async () => {
    for (const [more, expected] of [
      [encryption('http://www.idpf.org/2008/embedding'), false],
      [encryption('http://ns.adobe.com/pdf/enc#RC'), false],
      [encryption('http://www.w3.org/2001/04/xmlenc#aes128-cbc'), true],
      [{ 'META-INF/rights.xml': '<rights/>' }, true],
      [{ 'META-INF/sinf.xml': '<sinf/>' }, true],
    ] as const) {
      expect((await parsed('', '', '', more)).protected).toBe(expected);
    }
    expect((await readPackage(await open(await makeEpub({ title: 'D', drm: true })))).protected).toBe(true);
    expect((await readPackage(await open(await makeEpub({ title: 'F', obfuscatedFont: true })))).protected).toBe(false);
  });

  it.each([
    ['no container', { 'content.opf': opf() }],
    ['a container naming nothing', { 'META-INF/container.xml': '<container/>', 'content.opf': opf() }],
    ['a missing package file', { 'META-INF/container.xml': container('content.opf') }],
    ['a package file that is not XML', { 'META-INF/container.xml': container('content.opf'), 'content.opf': 'not xml' }],
    ['a package file nested without end', { 'META-INF/container.xml': container('content.opf'), 'content.opf': '<a>'.repeat(100_000) }],
  ])('rejects %s', async (_, entries: Record<string, string>) => {
    await expect(readPackage(await open(await makeZip(entries)))).rejects.toBeInstanceOf(BadZipError);
  });
});
