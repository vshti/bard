/**
 * A book's own pages without anything that runs or calls out (plan 4.2 Task 1).
 *
 * Book pages are shown in a frame of Bard's own origin, next to its sign-in,
 * so nothing in them is trusted. A chapter is rebuilt from what is known to be
 * harmless, never repaired in place. Two more layers stand behind this one: the
 * policy put into each chapter here, and the one of Bard's page
 * (build/contentPolicy.ts).
 */

import { EMPTY_ADDRESS, rewriteCss } from './css';

/** An outside link keeps its address here instead of in `href`. */
export const OUTSIDE_LINK = 'data-bard-outside';

const XHTML = 'http://www.w3.org/1999/xhtml';
const SVG = 'http://www.w3.org/2000/svg';
const MATHML = 'http://www.w3.org/1998/Math/MathML';
const XLINK = 'http://www.w3.org/1999/xlink';
const OPS = 'http://www.idpf.org/2007/ops';
const XML = 'http://www.w3.org/XML/1998/namespace';

/** Gone with all that is in them. In the names of every namespace. */
const DROPPED = new Set([
  'script', 'handler', 'listener', 'iframe', 'frame', 'frameset', 'noframes', 'embed', 'applet', 'param', 'portal',
  'base', 'meta', 'template', 'slot', 'audio', 'track',
  'input', 'button', 'select', 'textarea', 'datalist', 'output', 'keygen', 'dialog',
  // Animation in pictures: it can change an address, and nothing moves on a page that is only looked at.
  'animate', 'animatecolor', 'animatemotion', 'animatetransform', 'set', 'discard', 'mpath',
  'maction', 'annotation', 'annotation-xml',
]);
/** Gone themselves, but what is in them stays: often the text for those who can't show it. */
const UNWRAPPED = new Set(['object', 'form', 'noscript', 'fencedframe']);
/** Attributes that hold an address and are not needed. */
const DROPPED_ATTRIBUTES = new Set([
  'action', 'formaction', 'background', 'ping', 'cite', 'longdesc', 'data', 'srcdoc', 'codebase', 'classid', 'archive',
  'manifest', 'profile', 'usemap', 'srcset', 'imagesrcset', 'imagesizes', 'sizes', 'as', 'form', 'dynsrc', 'lowsrc', 'target', 'download', 'autoplay', 'autofocus', 'contenteditable',
  'attributename', 'http-equiv', 'is', 'nonce', 'popover', 'popovertarget', 'part', 'slot', OUTSIDE_LINK,
]);
const NAME = /^[a-z_][\w.-]*$/i;
/** What XML can't hold, so that the chapter can always be read again. */
// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** An address as a browser reads it: without the white space and control characters it skips. */
// eslint-disable-next-line no-control-regex
const bare = (address: string): string => address.replace(/[\u0000-\u0020\u007f-\u00a0\u200b-\u200f\u2028-\u202f\ufeff]/g, '');

const PICTURE = /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)[;,]/i;
const FONT = /^data:(?:font\/|application\/(?:x-)?font|application\/vnd\.ms-fontobject|application\/octet-stream)/i;

/** An address inside the book: relative, or a place on the same page. */
function isInside(address: string): boolean {
  const a = bare(address);
  return !/^[a-z][a-z0-9+.-]*:/i.test(a) && !/^[\\/]{2}/.test(a);
}

export const cleanCss = (css: string): string =>
  rewriteCss(css, (url) => (isInside(url) || PICTURE.test(url) || FONT.test(url) ? url : EMPTY_ADDRESS));

/** Attributes of a drawing that are read as CSS. */
const CSS_ATTRIBUTES = new Set([
  'style', 'fill', 'stroke', 'filter', 'mask', 'mask-image', 'clip-path', 'marker', 'marker-start', 'marker-mid', 'marker-end', 'cursor',
  'color-profile', 'font', 'font-family', 'content', 'background-image', 'list-style', 'list-style-image', 'border-image', 'shape-inside', 'shape-outside', 'offset-path',
]);

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
/** These end by themselves in HTML, and old books leave thousands of them open. */
const ENDS_ITSELF = /^(?:p|li|dt|dd|td|th|tr|tbody|thead|tfoot|option|optgroup|rt|rp|colgroup)$/i;
/** More open elements than this make a browser take minutes. No book has them. */
const MOST_OPEN = 2000;

/**
 * For a page read as HTML: `<title/>` would swallow the rest of the book, so it
 * is written out. Null when the page is made to hold the browser up. Reads
 * each character once.
 */
function openAndClosed(source: string): string | null {
  const out: string[] = [];
  let from = 0;
  let open = 0;
  for (let at = source.indexOf('<'); at >= 0; at = source.indexOf('<', at)) {
    if (source.startsWith('<!--', at)) {
      const end = source.indexOf('-->', at + 4);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    let i = at + 1;
    const closes = source[i] === '/';
    if (closes) i++;
    const start = i;
    while (i < source.length && /[\w:-]/.test(source[i]!)) i++;
    const name = source.slice(start, i);
    if (!/^[a-z]/i.test(name)) {
      at++;
      continue;
    }
    let quote = '';
    for (; i < source.length; i++) {
      const c = source[i]!;
      if (quote) {
        if (c === quote) quote = '';
      } else if (c === '"' || c === "'") quote = c;
      else if (c === '>' || c === '<') break;
    }
    if (i >= source.length || source[i] === '<') {
      at = Math.max(at + 1, i);
      continue;
    }
    const selfClosed = source[i - 1] === '/';
    if (!VOID.test(name)) {
      if (selfClosed && !closes) {
        out.push(source.slice(from, i - 1), `></${name}>`);
        from = i + 1;
      } else if (closes) open = Math.max(0, open - 1);
      else if (!ENDS_ITSELF.test(name) && ++open > MOST_OPEN) return null;
    }
    at = i + 1;
  }
  out.push(source.slice(from));
  return out.join('');
}

/** What is left of such a page: its text. */
function onlyText(source: string): Document {
  const doc = document.implementation.createHTMLDocument('');
  doc.body.textContent = source.replace(/<[^<>]*>/g, ' ');
  return doc;
}

/** Entities such as `&nbsp;` that a chapter uses without naming them. */
function writeOutEntities(source: string): string {
  const known = new Map<string, string>();
  return source.replace(/&([a-z][a-z0-9]*);/gi, (all, name: string) => {
    if (/^(?:amp|lt|gt|quot|apos)$/.test(name)) return all;
    let text = known.get(name);
    if (text === undefined) {
      const decoded = new DOMParser().parseFromString(all, 'text/html').body.textContent ?? '';
      text = decoded === all ? `&amp;${name};` : [...decoded].map((c) => `&#${c.codePointAt(0)};`).join('');
      known.set(name, text);
    }
    return text;
  });
}

function parse(source: string, mediaType: string): Document {
  const read = (text: string, type: DOMParserSupportedType): Document | null => {
    try {
      const doc = new DOMParser().parseFromString(text, type);
      return rootOf(doc) && !Document.prototype.getElementsByTagName.call(doc, 'parsererror').length ? doc : null;
    } catch {
      return null;
    }
  };
  const text = source.replace(/^\ufeff/, '');
  if (mediaType !== 'text/html') {
    const type = mediaType === 'image/svg+xml' ? mediaType : 'application/xhtml+xml';
    const doc = read(text, type) ?? read(writeOutEntities(text).replace(NOT_XML, ''), type);
    if (doc) return doc;
  }
  const html = openAndClosed(text.replace(/^\s*<\?xml[^>]*>/, ''));
  return html === null ? onlyText(text) : new DOMParser().parseFromString(html, 'text/html');
}

/**
 * A form answers `form.childNodes` with its field of that name, and so does a
 * document with a picture's: only the browser's own properties are asked.
 */
const kindOf = (n: Node): number => Reflect.get(Node.prototype, 'nodeType', n) as number;
const childrenOf = (n: Node): Iterable<Node> => Reflect.get(Node.prototype, 'childNodes', n) as NodeList;
const textOf = (n: Node): string => ((Reflect.get(Node.prototype, 'textContent', n) as string | null) ?? '').replace(NOT_XML, '');
const attributesOf = (e: Element): Iterable<Attr> => Reflect.get(Element.prototype, 'attributes', e) as NamedNodeMap;
const spaceOf = (n: Element | Attr): string | null =>
  Reflect.get(kindOf(n) === Node.ELEMENT_NODE ? Element.prototype : Attr.prototype, 'namespaceURI', n) as string | null;
const localOf = (n: Element | Attr): string => {
  const local = Reflect.get(kindOf(n) === Node.ELEMENT_NODE ? Element.prototype : Attr.prototype, 'localName', n) as string;
  return local.split(':').at(-1)!;
};
const attributeOf = (e: Element, name: string): string => Element.prototype.getAttribute.call(e, name) ?? '';
const rootOf = (doc: Document): Element => Reflect.get(Document.prototype, 'documentElement', doc) as Element;

const nameOf = (node: Element | Attr): string => localOf(node).toLowerCase();

function copyAttributes(from: Element, to: Element): void {
  const isLink = nameOf(from) === 'a' || nameOf(from) === 'area';
  for (const attribute of attributesOf(from)) {
    const [prefix] = attribute.name.includes(':') ? attribute.name.split(':') : [''];
    const local = attribute.localName.split(':').at(-1)!;
    const name = local.toLowerCase();
    const value = attribute.value.replace(NOT_XML, '');
    if (!NAME.test(local) || prefix === 'xmlns' || name === 'xmlns') continue;
    if (name.startsWith('on') || DROPPED_ATTRIBUTES.has(name)) continue;

    if (name === 'href') {
      const xlink = attribute.namespaceURI === XLINK || prefix === 'xlink';
      if (isInside(value) || (!isLink && nameOf(from) !== 'link' && PICTURE.test(bare(value)))) {
        // The engine loads what `xlink:href` names, and a picture in a drawing needs that. A link doesn't.
        if (!isLink && (xlink || spaceOf(from) === SVG)) to.setAttributeNS(XLINK, 'xlink:href', value);
        else to.setAttribute('href', value);
      } else if (isLink && /^(?:https?|mailto):/i.test(bare(value))) to.setAttribute(OUTSIDE_LINK, bare(value));
      continue;
    }
    if (name === 'src' || name === 'poster') {
      if (isInside(value) || PICTURE.test(bare(value))) to.setAttribute(name, value);
      continue;
    }
    // `document.name` and `window.name` are the book's then. Only a place to go to needs it.
    if (name === 'name' && nameOf(from) !== 'a') continue;
    if (attribute.namespaceURI === XML || prefix === 'xml') {
      if (name === 'lang' || name === 'space') to.setAttributeNS(XML, `xml:${name}`, value);
      continue;
    }
    if (attribute.namespaceURI === OPS || prefix === 'epub') {
      to.setAttributeNS(OPS, `epub:${name}`, value);
      continue;
    }
    if (prefix) continue;
    // Also `fill`, `filter` and the like of a picture, which can hold `url(…)`.
    to.setAttribute(local, CSS_ATTRIBUTES.has(name) ? cleanCss(value) : value);
  }
}

function copyChildren(from: Node, to: Element, depth: number): void {
  for (const child of childrenOf(from)) copy(child, to, depth);
}

/** A book deeper than this is made to break Bard; its text stays, flat. */
const DEEPEST = 400;

function copy(node: Node, to: Element, depth: number): void {
  const doc = to.ownerDocument;
  const kind = kindOf(node);
  if (kind === Node.TEXT_NODE || kind === Node.CDATA_SECTION_NODE) {
    to.append(doc.createTextNode(textOf(node)));
    return;
  }
  if (kind !== Node.ELEMENT_NODE) return;
  const from = node as Element;
  const name = nameOf(from);
  if (DROPPED.has(name)) return;
  if (depth > DEEPEST) {
    if (name !== 'style') to.append(doc.createTextNode(textOf(from)));
    return;
  }
  // `epub:switch` names several ways to show one thing; the last is for those who know none.
  if (name === 'switch' && spaceOf(from) === OPS) {
    const ways = [...childrenOf(from)].filter((n): n is Element => kindOf(n) === Node.ELEMENT_NODE);
    const way = ways.find((w) => nameOf(w) === 'default') ?? ways[0];
    if (way) copyChildren(way, to, depth + 1);
    return;
  }
  if (UNWRAPPED.has(name)) return copyChildren(from, to, depth + 1);
  if (name === 'style') {
    const style = doc.createElementNS(spaceOf(from) === SVG ? SVG : XHTML, 'style');
    const media = attributeOf(from, 'media');
    if (media) style.setAttribute('media', media);
    style.textContent = cleanCss(textOf(from));
    to.append(style);
    return;
  }
  if (name === 'link') {
    const rel = attributeOf(from, 'rel').toLowerCase().split(/\s+/);
    const href = attributeOf(from, 'href');
    if (!rel.includes('stylesheet') || rel.includes('alternate') || !href || !isInside(href)) return;
    const link = doc.createElementNS(XHTML, 'link');
    link.setAttribute('rel', 'stylesheet');
    link.setAttribute('href', href);
    const media = attributeOf(from, 'media');
    if (media) link.setAttribute('media', media);
    to.append(link);
    return;
  }
  // Films don't play in the reader yet: the picture that stands for one is enough, and nothing is loaded.
  if (name === 'video') {
    const poster = attributeOf(from, 'poster');
    if (!poster || !(isInside(poster) || PICTURE.test(bare(poster)))) return;
    const img = doc.createElementNS(XHTML, 'img');
    img.setAttribute('src', poster);
    const id = attributeOf(from, 'id');
    if (id) img.id = id;
    to.append(img);
    return;
  }
  const space = spaceOf(from);
  const known = space === SVG || space === MATHML ? space : XHTML;
  const local = localOf(from);
  const element = doc.createElementNS(known, NAME.test(local) ? (known === XHTML ? name : local) : 'span');
  copyAttributes(from, element);
  copyChildren(from, element, depth + 1);
  to.append(element);
}

function policy(origin: string): string {
  return `default-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data: ${origin}; media-src blob:`;
}

/**
 * A chapter as XHTML with a `head` and a `body`, whatever the book holds: a
 * page that can't be read is an empty one. A drawing (SVG) used as a chapter
 * gets a page around it.
 */
export function cleanChapter(source: string, mediaType: string, origin: string = globalThis.location?.origin ?? ''): string {
  const from = parse(source, mediaType);
  const doc = document.implementation.createDocument(XHTML, 'html', null);
  const html = doc.documentElement;
  html.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:epub', OPS);
  const head = html.appendChild(doc.createElementNS(XHTML, 'head'));
  const body = html.appendChild(doc.createElementNS(XHTML, 'body'));
  const meta = head.appendChild(doc.createElementNS(XHTML, 'meta'));
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', policy(origin));

  const root = rootOf(from);
  if (nameOf(root) !== 'html') {
    copy(root, body, 0);
  } else {
    copyAttributes(root, html);
    for (const part of childrenOf(root)) {
      if (kindOf(part) !== Node.ELEMENT_NODE) continue;
      const name = nameOf(part as Element);
      if (name === 'head') {
        for (const child of childrenOf(part)) {
          if (kindOf(child) === Node.ELEMENT_NODE && ['title', 'style', 'link'].includes(nameOf(child as Element))) copy(child, head, 0);
        }
      } else if (name === 'body') {
        copyAttributes(part as Element, body);
        copyChildren(part, body, 0);
      } else copy(part, body, 0);
    }
  }
  return new XMLSerializer().serializeToString(doc);
}

/** A drawing that a page shows as a picture: it stays a drawing. */
export function cleanSvg(source: string): string {
  const from = parse(source, 'image/svg+xml');
  const doc = document.implementation.createDocument(SVG, 'svg', null);
  const root = rootOf(from);
  if (nameOf(root) === 'svg') {
    copyAttributes(root, doc.documentElement);
    copyChildren(root, doc.documentElement, 0);
  }
  return new XMLSerializer().serializeToString(doc);
}
