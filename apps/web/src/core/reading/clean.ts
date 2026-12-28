/**
 * A book's own pages without anything that runs or calls out (plan 4.2 Task 1).
 *
 * Book pages are shown in a frame of Bard's own origin, next to its sign-in,
 * so nothing in them is trusted. A chapter is rebuilt from what is known to be
 * harmless, never repaired in place. Two more layers stand behind this one: the
 * policy put into each chapter here, and the one of Bard's page
 * (build/contentPolicy.ts).
 */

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
  'manifest', 'profile', 'usemap', 'dynsrc', 'lowsrc', 'target', 'download', 'autoplay', 'autofocus', 'contenteditable',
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

/** The addresses of `srcset`, all of them inside the book, or not used at all. */
function safeSrcset(value: string): boolean {
  if (/data:/i.test(value)) return false;
  return value.split(',').every((candidate) => isInside(candidate.trim().split(/\s+/)[0] ?? ''));
}

/** `\75rl(` is `url(` to a browser. Letters and the signs of an address are written out; the rest stays. */
function unescapeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-f]{1,6})[ \t\n\f\r]?|([g-z:/@(.-]))/gi, (all: string, hex?: string, sign?: string) => {
    if (sign !== undefined) return sign;
    const char = String.fromCodePoint(Math.min(parseInt(hex!, 16), 0x10ffff) || 0xfffd);
    return /[a-z0-9:/@(.-]/i.test(char) ? char : all;
  });
}

const EMPTY_ADDRESS = 'url("data:,")';

export function cleanCss(css: string): string {
  return unescapeCss(css.replace(/\/\*[^]*?(?:\*\/|$)/g, ' '))
    // Twice: what was hidden in a comment inside a comment.
    .replace(/\/\*[^]*?(?:\*\/|$)/g, ' ')
    .replace(/url\(\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$)|([^)]*))\s*(?:\)|$)/gi, (_, a?: string, b?: string, c?: string) => {
      const address = a ?? b ?? c ?? '';
      if (/["'\\\n]/.test(address)) return EMPTY_ADDRESS;
      return isInside(address) || PICTURE.test(address) || FONT.test(address) ? `url("${address.trim()}")` : EMPTY_ADDRESS;
    })
    .replace(/@import\s*(?:"([^"]*)(?:"|$)|'([^']*)(?:'|$))/gi, (_, a?: string, b?: string) => {
      const address = a ?? b ?? '';
      return isInside(address) && !/[\\\n"]/.test(address) ? `@import "${address}"` : `@import ${EMPTY_ADDRESS}`;
    })
    // Other ways to name an address: the rule around them no longer counts.
    .replace(/(?:-webkit-)?(?:image-set|cross-fade)\s*\(|\b(?:image|src|expression)\s*\(/gi, 'bard-none(')
    .replace(/-moz-binding|\bbehaviou?r(?=\s*:)/gi, 'bard-none');
}

/** `<title/>` in a page read as HTML would swallow the rest of the book. */
const openAndClosed = (source: string): string =>
  source.replace(/<([a-z][\w:-]*)((?:[^<>"']|"[^"]*"|'[^']*')*)\/>/gi, (all, name: string, rest: string) =>
    /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(name) ? all : `<${name}${rest}></${name}>`);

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
      return doc.documentElement && !doc.getElementsByTagName('parsererror').length ? doc : null;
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
  return new DOMParser().parseFromString(openAndClosed(text.replace(/^\s*<\?xml[^>]*>/, '')), 'text/html');
}

const nameOf = (node: Element | Attr): string => (node.localName.split(':').at(-1) ?? '').toLowerCase();

function copyAttributes(from: Element, to: Element): void {
  const isLink = nameOf(from) === 'a' || nameOf(from) === 'area';
  for (const attribute of from.attributes) {
    const [prefix] = attribute.name.includes(':') ? attribute.name.split(':') : [''];
    const local = attribute.localName.split(':').at(-1)!;
    const name = local.toLowerCase();
    const value = attribute.value.replace(NOT_XML, '');
    if (!NAME.test(local) || prefix === 'xmlns' || name === 'xmlns') continue;
    if (name.startsWith('on') || DROPPED_ATTRIBUTES.has(name)) continue;

    if (name === 'href') {
      const xlink = attribute.namespaceURI === XLINK || prefix === 'xlink';
      if (isInside(value) || (!isLink && nameOf(from) !== 'link' && PICTURE.test(bare(value)))) {
        if (xlink) to.setAttributeNS(XLINK, 'xlink:href', value);
        else to.setAttribute('href', value);
      } else if (isLink && /^(?:https?|mailto):/i.test(bare(value))) to.setAttribute(OUTSIDE_LINK, bare(value));
      continue;
    }
    if (name === 'src' || name === 'poster') {
      if (isInside(value) || PICTURE.test(bare(value))) to.setAttribute(name, value);
      continue;
    }
    if (name === 'srcset') {
      if (safeSrcset(value)) to.setAttribute(name, value);
      continue;
    }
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
    to.setAttribute(local, name === 'style' || /url|\\/i.test(value) ? cleanCss(value) : value);
  }
}

function copyChildren(from: Node, to: Element, depth: number): void {
  for (const child of from.childNodes) copy(child, to, depth);
}

/** A book deeper than this is made to break Bard; its text stays, flat. */
const DEEPEST = 400;

function copy(node: Node, to: Element, depth: number): void {
  const doc = to.ownerDocument;
  if (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE) {
    to.append(doc.createTextNode((node.nodeValue ?? '').replace(NOT_XML, '')));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const from = node as Element;
  const name = nameOf(from);
  if (DROPPED.has(name)) return;
  if (depth > DEEPEST) {
    if (name !== 'style') to.append(doc.createTextNode((from.textContent ?? '').replace(NOT_XML, '')));
    return;
  }
  if (UNWRAPPED.has(name)) return copyChildren(from, to, depth + 1);
  if (name === 'style') {
    const style = doc.createElementNS(from.namespaceURI === SVG ? SVG : XHTML, 'style');
    const media = from.getAttribute('media');
    if (media) style.setAttribute('media', media);
    style.textContent = cleanCss((from.textContent ?? '').replace(NOT_XML, ''));
    to.append(style);
    return;
  }
  if (name === 'link') {
    if (!/\bstylesheet\b/i.test(from.getAttribute('rel') ?? '') || !isInside(from.getAttribute('href') ?? '')) return;
  }
  // Films don't play in the reader yet: the picture that stands for one is enough, and nothing is loaded.
  if (name === 'video') {
    const poster = from.getAttribute('poster');
    if (!poster || !(isInside(poster) || PICTURE.test(bare(poster)))) return;
    const img = doc.createElementNS(XHTML, 'img');
    img.setAttribute('src', poster);
    if (from.id) img.id = from.id;
    to.append(img);
    return;
  }
  const known = from.namespaceURI === SVG || from.namespaceURI === MATHML ? from.namespaceURI : XHTML;
  const local = from.localName.split(':').at(-1)!;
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

  const root = from.documentElement;
  if (nameOf(root) !== 'html') {
    copy(root, body, 0);
  } else {
    copyAttributes(root, html);
    for (const part of root.children) {
      const name = nameOf(part);
      if (name === 'head') {
        for (const child of part.children) if (['title', 'style', 'link'].includes(nameOf(child))) copy(child, head, 0);
      } else if (name === 'body') {
        copyAttributes(part, body);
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
  const root = from.documentElement;
  if (nameOf(root) === 'svg') {
    copyAttributes(root, doc.documentElement);
    copyChildren(root, doc.documentElement, 0);
  }
  return new XMLSerializer().serializeToString(doc);
}
