// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { cleanChapter, cleanCss, cleanSvg, OUTSIDE_LINK } from '../../../src/core/reading/clean';
import { ATTACKS, HIT, LEAK, rawChapter } from '../../../src/dev/hostileEpub';

const XHTML = 'application/xhtml+xml';
const clean = (source: string, type = XHTML): Document => {
  const doc = new DOMParser().parseFromString(cleanChapter(source, type, 'https://bard.test'), 'application/xhtml+xml');
  expect(doc.getElementsByTagName('parsererror')).toHaveLength(0);
  expect(doc.querySelector('html > head')).not.toBeNull();
  expect(doc.querySelector('html > body')).not.toBeNull();
  return doc;
};
const page = (body: string, head = ''): string =>
  `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>${head}</head><body>${body}</body></html>`;
const everything = (doc: Document): string => new XMLSerializer().serializeToString(doc);

/** Nothing left that runs, or that names an address outside, except where outside links are kept. */
function harmless(doc: Document): void {
  for (const el of doc.querySelectorAll('*')) {
    expect(['script', 'iframe', 'object', 'embed', 'base', 'form', 'input', 'animate', 'set', 'audio', 'video']).not.toContain(el.localName);
    for (const a of el.attributes) {
      expect(a.localName.startsWith('on'), a.name).toBe(false);
      if (a.name !== OUTSIDE_LINK) expect(a.value, a.name).not.toMatch(/leak|javascript:|data:text/i);
    }
    // A rule that no browser knows names nothing.
    if (el.localName === 'style') expect(el.textContent!.replace(/bard-none\("[^"]*"/g, '')).not.toMatch(/leak/);
  }
}

describe('cleanChapter', () => {
  it.each(ATTACKS.map((a) => [a.name, a] as const))('takes out: %s', (_, attack) => {
    const doc = clean(rawChapter(attack));
    harmless(doc);
    expect(doc.querySelector(attack.stays), attack.stays).not.toBeNull();
    expect(doc.querySelector('p#end')?.getAttributeNS('http://www.idpf.org/2007/ops', 'type')).toBe('note');
    expect([...doc.childNodes].some((n) => n.nodeType === Node.PROCESSING_INSTRUCTION_NODE)).toBe(false);
  });

  it('does the same for a chapter read as HTML', () => {
    for (const attack of ATTACKS) {
      const doc = clean(rawChapter(attack), 'text/html');
      harmless(doc);
      expect(doc.querySelector('p#end'), attack.name).not.toBeNull();
    }
  });

  it('puts the policy first, with the address of Bard for its fonts', () => {
    const meta = clean(page('x', '<style>p{}</style><title>t</title>')).querySelector('head')!.firstElementChild!;
    expect(meta.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(meta.getAttribute('content')).toBe(
      "default-src 'none'; img-src blob: data:; style-src blob: 'unsafe-inline'; font-src blob: data: https://bard.test; media-src blob:",
    );
  });

  it('keeps what a page is made of', () => {
    const doc = clean(page(
      `<h1 class="t" id="c1" lang="de">Eins</h1><p epub:type="bridgehead" style="color: red">a <i>b</i> <a href="ch2.xhtml#x">c</a> <a href="#n">d</a></p>
       <img src="../images/map%201.png" alt="Map"/><math xmlns="http://www.w3.org/1998/Math/MathML"><mi>x</mi></math>
       <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><linearGradient id="g"/><path d="M0 0" fill="url(#g)"/></svg><table><tr><td colspan="2">t</td></tr></table>`,
      '<link rel="stylesheet" href="../style.css"/><style>p { color: blue; background: url(paper.png) }</style>',
    ));
    expect(doc.querySelector('h1.t#c1')?.getAttribute('lang')).toBe('de');
    expect(doc.querySelector('p')?.getAttribute('style')).toBe('color: red');
    expect([...doc.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['ch2.xhtml#x', '#n']);
    expect(doc.querySelector('img')?.getAttribute('src')).toBe('../images/map%201.png');
    expect(doc.querySelector('mi')?.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
    expect(doc.querySelector('linearGradient')?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(doc.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 1 1');
    expect(doc.querySelector('path')?.getAttribute('fill')).toBe('url("#g")');
    expect(doc.querySelector('td')?.getAttribute('colspan')).toBe('2');
    expect(doc.querySelector('link')?.getAttribute('href')).toBe('../style.css');
    expect(doc.querySelector('style')?.textContent).toContain('url("paper.png")');
  });

  it('keeps the address of an outside link where nothing follows it', () => {
    const doc = clean(page('<a href="https://example.com/a?b=1&amp;c=2">x</a><a href="mailto:a@example.com">y</a><a href="tel:1">z</a><a href="//example.com">w</a>'));
    expect([...doc.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.getAttribute(OUTSIDE_LINK)])).toEqual([
      [null, 'https://example.com/a?b=1&c=2'], [null, 'mailto:a@example.com'], [null, null], [null, null],
    ]);
  });

  it('believes no address a book writes there itself', () => {
    const doc = clean(page(`<a ${OUTSIDE_LINK}="javascript:1" href="#a">x</a>`));
    expect(doc.querySelector('a')?.hasAttribute(OUTSIDE_LINK)).toBe(false);
  });

  it.each([
    ['an entity nobody named', page('<p>a&nbsp;b &eacute;t&eacute; &amp; &lt;c></p>'), 'a\u00a0b été & <c>'],
    ['an unclosed paragraph', '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>a<p>b</body></html>', 'ab'],
    ['no body', '<html xmlns="http://www.w3.org/1999/xhtml"><head><title>t</title></head></html>', ''],
    ['nothing at all', '', ''],
    ['no namespace', '<html><head><title>t</title></head><body><p>a</p></body></html>', 'a'],
    ['a prefix without a name', '<html><body><o:p>a</o:p><p foo"="1">b</p></body></html>', 'ab'],
    ['an empty title, unclosed elsewhere', '<html><head><title/></head><body><a id="x"/><p>a<br>b</p></body></html>', 'ab'],
    ['signs that XML can\'t hold', '<html><body><p>a\u0001b\ud800c</p></body></html>', 'abc'],
    ['a byte order mark', `\ufeff${page('a')}`, 'a'],
  ])('shows a chapter with %s', (_, source, text) => {
    expect(clean(source).body.textContent).toBe(text);
  });

  it('puts a page around a drawing, and leaves a picture one', () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" onload="${HIT.replace(/"/g, '')}"><rect/><image href="${LEAK}"/></svg>`;
    expect(clean(svg, 'image/svg+xml').querySelector('body > svg > rect')).not.toBeNull();
    const picture = new DOMParser().parseFromString(cleanSvg(svg), 'image/svg+xml');
    harmless(picture);
    expect(picture.documentElement.localName).toBe('svg');
    expect(picture.querySelector('rect')).not.toBeNull();
    expect(cleanSvg('no drawing')).toContain('<svg');
  });

  it('changes neither the text nor the order of text and pictures', () => {
    const body = '<h1>A</h1><p id="a">b <b>c</b><img src="1.png" alt=""/> d</p><div>e<svg xmlns="http://www.w3.org/2000/svg"><text>f</text></svg></div>';
    const before = new DOMParser().parseFromString(page(body), 'application/xhtml+xml').body;
    const after = clean(page(body)).body;
    expect(after.textContent).toBe(before.textContent);
    expect([...after.querySelectorAll('*')].map((e) => e.localName)).toEqual([...before.querySelectorAll('*')].map((e) => e.localName));
  });

  it('is the same when cleaned twice', () => {
    for (const attack of ATTACKS) {
      const once = clean(rawChapter(attack));
      const twice = clean(everything(once));
      expect(twice.body.innerHTML).toBe(once.body.innerHTML);
    }
  });

  it('survives a page nested too deep', () => {
    const deep = `${'<div>'.repeat(3000)}x${'</div>'.repeat(3000)}`;
    expect(clean(page(deep)).body.textContent).toBe('x');
  });
});

describe('cleanCss', () => {
  it.each([
    [`a{background:url(${LEAK})}`],
    [`a{background:url( "${LEAK}" )}`],
    [`a{background:url('//localhost/leak')}`],
    [`a{background:u\\72l(${LEAK})}`],
    [`a{background:\\000075rl(${LEAK})}`],
    [`a{background:url(h\\74tp://localhost/leak)}`],
    [`a{background:url(${LEAK}`],
    [`@import "${LEAK}";`],
    [`@import '${LEAK}`],
    [`@import/**/"${LEAK}";`],
    [`@im\\port "${LEAK}";`],
    [`a{background:/*/**/url(${LEAK})}`],
  ])('takes out %s', (css) => {
    expect(cleanCss(css)).not.toMatch(/leak/);
  });

  it('switches off what else can name an address or run', () => {
    expect(cleanCss('a{background:-webkit-image-set("x" 1x);width:expression(1);-moz-binding:url(x);behavior:url(x)}'))
      .not.toMatch(/image-set|expression|binding|behavior/);
  });

  it('keeps addresses inside the book, and small pictures and fonts written into it', () => {
    const css = '@import "more.css"; a{background:url("img/a b.png")} b{background:url("data:image/png;base64,AA==")} @font-face{src:url("data:font/woff2;base64,AA==")}';
    expect(cleanCss(css)).toBe(css);
    expect(cleanCss('a{background:url(data:image/svg+xml,x)}')).toBe('a{background:url("data:,")}');
  });

  it('leaves signs written as numbers alone', () => {
    const css = 'q::before{content:"\\201C"} li::before{content:"\\A \\2022"}';
    expect(cleanCss(css)).toBe(css);
  });
});
