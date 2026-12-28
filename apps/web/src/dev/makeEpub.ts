/**
 * Small EPUBs and ZIPs for tests and the demo (plan 4.1 Task 1). In no
 * production build: tests/dev/buildGuard.test.ts looks for the generator name.
 */

export interface ZipOptions {
  deflate?: boolean;
  comment?: string;
  /** Extra bytes in each entry's own header that the directory does not have. */
  localExtra?: number;
  /** Sizes and offsets in ZIP64 form. */
  zip64?: boolean;
}

export interface EpubOptions {
  title: string;
  author?: string;
  series?: [string, number];
  cover?: { mime: string; bytes: Uint8Array; epub2?: boolean };
  narrationMs?: number;
  drm?: boolean;
  obfuscatedFont?: boolean;
  opfPath?: string;
  deflate?: boolean;
  /** The reading order (plan 4.2). Without it: one short chapter, `ch1.xhtml`. */
  chapters?: EpubChapter[];
  /** More files of the book, by their path beside the package file. */
  files?: Record<string, string | Uint8Array>;
  /** `pre-paginated`: a book with fixed pages. */
  layout?: string;
  rtl?: boolean;
  /** Size of a filler entry ahead of the rest, for a large book. */
  pad?: number;
}

export interface EpubChapter {
  /** Default: ch1.xhtml, ch2.xhtml, … */
  path?: string;
  title: string;
  /** What is in `<body>`, or the whole file with `raw`. */
  body: string;
  head?: string;
  mediaType?: string;
  raw?: boolean;
  /** Not in the reading order proper (`linear="no"`). */
  aside?: boolean;
  /** Not in the contents. */
  unlisted?: boolean;
  /** Its narration (plan 4.3): what is in the `<body>` of its timing file, `<path>.smil`. */
  smil?: string;
}

/** The pieces of a timing file: `[id, begin, end]` in seconds, of the sound at `audio`. Without an end none is given. */
export function smilOf(chapter: string, audio: string, clips: Array<[id: string, begin: number, end?: number]>): string {
  return clips.map(([id, begin, end]) => `<par><text src="${chapter}#${id}"/><audio src="${audio}" clipBegin="${begin}s"${end === undefined ? '' : ` clipEnd="${end}s"`}/></par>`).join('');
}

const TYPES: Record<string, string> = {
  css: 'text/css', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  xhtml: 'application/xhtml+xml', html: 'text/html', woff2: 'font/woff2', js: 'text/javascript', mp3: 'audio/mpeg', wav: 'audio/wav',
};

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let crc = n;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  return crc;
});

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ CRC[(crc ^ data[i]!) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([new Uint8Array(data)]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Little-endian fields as [bytes, value] pairs. */
function record(...fields: Array<[2 | 4 | 8, number]>): Uint8Array {
  const out = new Uint8Array(fields.reduce((n, [size]) => n + size, 0));
  const view = new DataView(out.buffer);
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) view.setUint16(at, value, true);
    else if (size === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += size;
  }
  return out;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A ZIP of the entries in the order given. `mimetype` is always stored. */
export async function makeZip(entries: Record<string, string | Uint8Array>, o: ZipOptions = {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  const wide = (n: number): number => (o.zip64 ? 0xffffffff : n);
  const UTF8_NAMES = 0x0800;

  for (const [name, content] of Object.entries(entries)) {
    const data = typeof content === 'string' ? utf8(content) : content;
    const method = o.deflate && name !== 'mimetype' ? 8 : 0;
    const packed = method === 8 ? await deflateRaw(data) : data;
    const nameBytes = utf8(name);
    const crc = crc32(data);
    const localExtra = new Uint8Array(o.localExtra ?? 0);
    const extra = o.zip64 ? record([2, 1], [2, 24], [8, data.length], [8, packed.length], [8, offset]) : new Uint8Array(0);
    // version, flags, method, time, date, crc, sizes, name length
    const common: Array<[2 | 4, number]> = [
      [2, 45], [2, UTF8_NAMES], [2, method], [2, 0], [2, 0x21], [4, crc],
      [4, packed.length], [4, data.length], [2, nameBytes.length],
    ];
    const local = join([record([4, 0x04034b50], ...common, [2, localExtra.length]), nameBytes, localExtra, packed]);
    directory.push(
      join([
        record(
          [4, 0x02014b50], [2, 45], [2, 45], [2, UTF8_NAMES], [2, method], [2, 0], [2, 0x21], [4, crc],
          [4, wide(packed.length)], [4, wide(data.length)], [2, nameBytes.length], [2, extra.length],
          [2, 0], [2, 0], [2, 0], [4, 0], [4, wide(offset)],
        ),
        nameBytes,
        extra,
      ]),
    );
    parts.push(local);
    offset += local.length;
  }

  const central = join(directory);
  const count = directory.length;
  parts.push(central);
  if (o.zip64) {
    parts.push(
      record([4, 0x06064b50], [8, 44], [2, 45], [2, 45], [4, 0], [4, 0], [8, count], [8, count], [8, central.length], [8, offset]),
      record([4, 0x07064b50], [4, 0], [8, offset + central.length], [4, 1]),
    );
  }
  const comment = utf8(o.comment ?? '');
  const shortCount = o.zip64 ? 0xffff : count;
  parts.push(
    record(
      [4, 0x06054b50], [2, 0], [2, 0], [2, shortCount], [2, shortCount],
      [4, wide(central.length)], [4, wide(offset)], [2, comment.length],
    ),
    comment,
  );
  return join(parts);
}

const escape = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function encryption(algorithm: string, uri: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
  <enc:EncryptedData>
    <enc:EncryptionMethod Algorithm="${algorithm}"/>
    <enc:CipherData><enc:CipherReference URI="${uri}"/></enc:CipherData>
  </enc:EncryptedData>
</encryption>`;
}

/** An EPUB, of one short chapter unless `chapters` says more. Its audio and fonts are stand-ins, not playable. */
export async function makeEpub(o: EpubOptions): Promise<Uint8Array> {
  const opfPath = o.opfPath ?? 'OEBPS/content.opf';
  const folder = opfPath.slice(0, opfPath.lastIndexOf('/') + 1);
  const narrated = o.narrationMs !== undefined;
  /** A timing file and sound only to look like one. */
  const hasStandIn = narrated && !o.chapters?.some((c) => c.smil !== undefined);
  const extension = o.cover?.mime.split('/')[1] ?? '';
  const coverHref = `images/cover.${extension}`;

  const chapters = (o.chapters ?? [{ title: 'One', body: '<p id="p1">Once upon a time.</p>' }]).map((c, i) => ({
    ...c,
    path: c.path ?? `ch${i + 1}.xhtml`,
  }));

  const metadata = [
    `<dc:identifier id="id">urn:bard:test</dc:identifier>`,
    `<dc:title>${escape(o.title)}</dc:title>`,
    `<dc:language>en</dc:language>`,
    `<meta name="generator" content="bard-make-epub"/>`,
  ];
  if (o.author) metadata.push(`<dc:creator>${escape(o.author)}</dc:creator>`);
  if (o.series) {
    metadata.push(
      `<meta property="belongs-to-collection" id="series">${escape(o.series[0])}</meta>`,
      `<meta refines="#series" property="group-position">${o.series[1]}</meta>`,
    );
  }
  if (o.layout) metadata.push(`<meta property="rendition:layout">${o.layout}</meta>`);
  if (narrated) metadata.push(`<meta property="media:duration">${o.narrationMs! / 1000}s</meta>`);
  if (o.cover?.epub2) metadata.push(`<meta name="cover" content="img"/>`);

  const manifest = [
    `<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>`,
    ...chapters.map((c, i) =>
      `<item id="ch${i + 1}" href="${escape(encodeURI(c.path))}" media-type="${c.mediaType ?? 'application/xhtml+xml'}"${c.smil !== undefined ? ` media-overlay="overlay${i + 1}"` : hasStandIn && i === 0 ? ' media-overlay="smil1"' : ''}/>`),
    ...chapters.flatMap((c, i) => (c.smil === undefined ? [] : [`<item id="overlay${i + 1}" href="${escape(encodeURI(c.path))}.smil" media-type="application/smil+xml"/>`])),
    ...Object.keys(o.files ?? {}).map((path, i) =>
      `<item id="file${i + 1}" href="${escape(encodeURI(path))}" media-type="${TYPES[path.split('.').at(-1)!] ?? 'application/octet-stream'}"/>`),
  ];
  if (hasStandIn) {
    manifest.push(
      `<item id="smil1" href="ch1.smil" media-type="application/smil+xml"/>`,
      `<item id="audio1" href="ch1.mp3" media-type="audio/mpeg"/>`,
    );
  }
  if (o.cover) {
    const property = o.cover.epub2 ? '' : ' properties="cover-image"';
    manifest.push(`<item id="img" href="${coverHref}" media-type="${o.cover.mime}"${property}/>`);
  }
  if (o.obfuscatedFont) manifest.push(`<item id="font" href="font.otf" media-type="font/otf"/>`);

  const page = (body: string, title = o.title, head = ''): string =>
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>${escape(title)}</title>${head}</head><body>${body}</body></html>`;

  const entries: Record<string, string | Uint8Array> = {
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': `<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
  };
  if (o.drm) {
    entries['META-INF/encryption.xml'] = encryption('http://www.w3.org/2001/04/xmlenc#aes128-cbc', `${folder}ch1.xhtml`);
  } else if (o.obfuscatedFont) {
    entries['META-INF/encryption.xml'] = encryption('http://www.idpf.org/2008/embedding', `${folder}font.otf`);
  }
  if (o.pad) entries[`${folder}padding.bin`] = new Uint8Array(o.pad);
  entries[opfPath] = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">${metadata.join('')}</metadata>
  <manifest>${manifest.join('')}</manifest>
  <spine${o.rtl ? ' page-progression-direction="rtl"' : ''}>${chapters.map((c, i) => `<itemref idref="ch${i + 1}"${c.aside ? ' linear="no"' : ''}/>`).join('')}</spine>
</package>`;
  const listed = chapters.filter((c) => !c.unlisted).map((c) => `<li><a href="${escape(encodeURI(c.path))}">${escape(c.title)}</a></li>`);
  entries[`${folder}nav.xhtml`] = page(`<nav epub:type="toc"><ol>${listed.join('')}</ol></nav>`);
  for (const c of chapters) entries[folder + c.path] = c.raw ? c.body : page(c.body, c.title, c.head);
  for (const [path, content] of Object.entries(o.files ?? {})) entries[folder + path] = content;
  for (const c of chapters) {
    if (c.smil !== undefined) entries[`${folder}${c.path}.smil`] = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops" version="3.0"><body>${c.smil}</body></smil>`;
  }
  if (hasStandIn) {
    entries[`${folder}ch1.smil`] = `<?xml version="1.0" encoding="UTF-8"?>
<smil xmlns="http://www.w3.org/ns/SMIL" version="3.0"><body><par><text src="ch1.xhtml#p1"/><audio src="ch1.mp3"/></par></body></smil>`;
    entries[`${folder}ch1.mp3`] = new Uint8Array(16);
  }
  if (o.cover) entries[`${folder}${coverHref}`] = o.cover.bytes;
  if (o.obfuscatedFont) entries[`${folder}font.otf`] = new Uint8Array(16);

  return makeZip(entries, { deflate: o.deflate });
}
