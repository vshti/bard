/**
 * What an EPUB's package file says (plan 4.1 Task 1): names, cover, narration
 * and protection.
 *
 * Its own parse, not sidecars.parseOpf: here names must stay as written
 * ("1984" is a title, not a number) and element prefixes vary between books.
 */
import { XMLParser } from 'fast-xml-parser';
import { BadZipError, type ZipFile } from './zip';

export interface EpubPackage {
  title?: string;
  author?: string;
  description?: string;
  series?: string;
  seriesIndex?: number;
  coverPath?: string;
  coverMime?: string;
  narrated: boolean;
  narrationMs?: number;
  protected: boolean;
}

/** A package file is far smaller; parsing more would fill the memory. */
const MOST_XML = 8 * 1024 * 1024;

/** Algorithms that only hide fonts; the book itself stays readable. */
const FONT_HIDING = ['http://www.idpf.org/2008/embedding', 'http://ns.adobe.com/pdf/enc#RC'];

type Node = Record<string, unknown>;

/** Elements and text alike as a list of objects; text is under `#text`. */
function nodes(value: unknown): Node[] {
  const list = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return list.map((v) => (typeof v === 'object' && v !== null ? (v as Node) : { '#text': v }));
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

const textOf = (node: Node | undefined): string | undefined => str(node?.['#text']);
const attr = (node: Node | undefined, name: string): string | undefined => str(node?.[`@_${name}`]);

async function readXml(zip: ZipFile, path: string): Promise<Node> {
  const bytes = await zip.read(path, MOST_XML);
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try {
    return new XMLParser({
      ignoreAttributes: false,
      attributeNamePrefix: '@_',
      removeNSPrefix: true,
      parseTagValue: false,
      htmlEntities: true,
    }).parse(new TextDecoder(encoding).decode(bytes)) as Node;
  } catch {
    throw new BadZipError('unreadable XML');
  }
}

/** An href of the package file as a name in the ZIP. */
function resolve(packagePath: string, href: string): string {
  const parts = packagePath.split('/').slice(0, -1);
  for (const part of href.split('#')[0].split('/')) {
    if (part === '..') parts.pop();
    else if (part !== '.' && part !== '') parts.push(part);
  }
  return parts.join('/');
}

const UNIT_MS: Record<string, number> = { h: 3_600_000, min: 60_000, s: 1000, ms: 1 };

/** A SMIL clock value: `h:mm:ss.f`, `mm:ss`, `5.5h`, `30min`, `12s`, `900ms`. */
function clockMs(value: string): number | undefined {
  const clock = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(value);
  if (clock) {
    const [, h = '0', m, s] = clock;
    return Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000);
  }
  const count = /^(\d+(?:\.\d+)?)(h|min|s|ms)?$/.exec(value);
  return count ? Math.round(Number(count[1]) * UNIT_MS[count[2] ?? 's']) : undefined;
}

async function isProtected(zip: ZipFile): Promise<boolean> {
  if (zip.has('META-INF/rights.xml') || zip.has('META-INF/sinf.xml')) return true;
  if (!zip.has('META-INF/encryption.xml')) return false;
  const [root] = nodes((await readXml(zip, 'META-INF/encryption.xml'))['encryption']);
  return nodes(root?.['EncryptedData']).some((data) => {
    const algorithm = attr(nodes(data['EncryptionMethod'])[0], 'Algorithm');
    return algorithm !== undefined && !FONT_HIDING.includes(algorithm);
  });
}

/** BadZipError when it is no EPUB. */
export async function readPackage(zip: ZipFile): Promise<EpubPackage> {
  const [container] = nodes((await readXml(zip, 'META-INF/container.xml'))['container']);
  const path = attr(nodes(nodes(container?.['rootfiles'])[0]?.['rootfile'])[0], 'full-path');
  if (!path) throw new BadZipError('no package file named');
  const [root] = nodes((await readXml(zip, path))['package']);
  if (root?.['manifest'] === undefined) throw new BadZipError('not a package file');

  const [metadata] = nodes(root['metadata']);
  const metas = nodes(metadata?.['meta']);
  const items = nodes(nodes(root['manifest'])[0]?.['item']);
  // A map: a hostile book may hold very many items and spine entries.
  const ids = new Map(items.map((i) => [attr(i, 'id'), i]));
  const byId = (id: string | undefined): Node | undefined => (id ? ids.get(id) : undefined);
  /** `<meta name="…" content="…">`, the EPUB 2 form. */
  const named = (name: string): string | undefined => attr(metas.find((m) => attr(m, 'name') === name), 'content');
  /** `<meta property="…">text</meta>` about the book itself, not about another element. */
  const property = (name: string): Node | undefined =>
    metas.find((m) => attr(m, 'property') === name && attr(m, 'refines') === undefined);

  const out: EpubPackage = { narrated: false, protected: await isProtected(zip) };

  const title = textOf(nodes(metadata?.['title'])[0]);
  if (title) out.title = title;
  const authors = nodes(metadata?.['creator']).map(textOf).filter((a) => a !== undefined);
  if (authors.length > 0) out.author = authors.join(', ');
  const description = textOf(nodes(metadata?.['description'])[0]);
  if (description) out.description = description;

  const collection = property('belongs-to-collection');
  const series = textOf(collection) ?? named('calibre:series');
  if (series) {
    out.series = series;
    const id = attr(collection, 'id');
    const position = textOf(collection)
      ? textOf(metas.find((m) => id && attr(m, 'refines') === `#${id}` && attr(m, 'property') === 'group-position'))
      : named('calibre:series_index');
    if (position && Number.isFinite(Number(position))) out.seriesIndex = Number(position);
  }

  const isImage = (i: Node): boolean => attr(i, 'media-type')?.startsWith('image/') === true;
  const inZip = (i: Node): boolean => zip.has(resolve(path, attr(i, 'href') ?? ''));
  const meta = byId(named('cover'));
  const cover = [
    items.find((i) => attr(i, 'properties')?.split(/\s+/).includes('cover-image')),
    meta && isImage(meta) ? meta : undefined,
    items.find((i) => isImage(i) && /cover/i.test(`${attr(i, 'id')} ${attr(i, 'href')}`) && inZip(i)),
  ].find((i) => i !== undefined && inZip(i));
  if (cover) {
    out.coverPath = resolve(path, attr(cover, 'href') ?? '');
    const mime = attr(cover, 'media-type');
    if (mime) out.coverMime = mime;
  }

  out.narrated = nodes(nodes(root['spine'])[0]?.['itemref']).some((ref) => {
    const overlay = byId(attr(byId(attr(ref, 'idref')), 'media-overlay'));
    return attr(overlay, 'media-type') === 'application/smil+xml';
  });
  if (out.narrated) {
    const ms = clockMs(textOf(property('media:duration')) ?? '');
    if (ms !== undefined && Number.isFinite(ms)) out.narrationMs = ms;
  }
  return out;
}
