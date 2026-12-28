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

  it('is not misled by what a form calls its fields', () => {
    for (const name of ['localName', 'childNodes', 'nodeType', 'attributes', 'namespaceURI', 'textContent', 'getAttribute', 'documentElement', 'nodeName']) {
      const doc = clean(page(`<form><input name="${name}"/><img name="${name}" id="${name}" src="1.png" alt=""/><p>text</p></form><img name="${name}" src="2.png" alt=""/>`));
      expect(doc.body.textContent, name).toBe('text');
      expect(doc.querySelectorAll('img'), name).toHaveLength(2);
      expect(doc.querySelectorAll('[name]'), name).toHaveLength(0);
      expect(clean(`<form><input name="${name}"><p>text</p></form><img name="${name}">`, 'text/html').body.textContent, name).toBe('text');
    }
  });

  it('writes a style sheet\'s link itself', () => {
    const doc = clean(page('x', `<link rel="preload stylesheet" as="image" href="a.css" imagesrcset="${LEAK} 1x" media="print"/><link rel="alternate stylesheet" href="b.css"/>`));
    expect([...doc.querySelectorAll('link')].map((l) => [...l.attributes].map((a) => `${a.name}=${a.value}`))).toEqual([['rel=stylesheet', 'href=a.css', 'media=print']]);
  });

  it('cleans what a drawing reads as CSS, also without url()', () => {
    const doc = clean(page(`<svg xmlns="http://www.w3.org/2000/svg"><g mask="image-set('${LEAK}' 1x)" cursor="image-set('${LEAK}' 1x)" fill="#123456"/></svg><img alt="a url (1)" src="1.png"/>`));
    expect(doc.querySelector('g')?.getAttribute('mask')).toMatch(/^bard-none\(/);
    expect(doc.querySelector('g')?.getAttribute('cursor')).toMatch(/^bard-none\(/);
    expect(doc.querySelector('g')?.getAttribute('fill')).toBe('#123456');
    expect(doc.querySelector('img')?.getAttribute('alt')).toBe('a url (1)');
  });

  it('names the pictures of a drawing where the engine looks, and its links where it doesn\'t', () => {
    const doc = clean(page('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><image href="1.png"/><image xlink:href="2.png"/><a xlink:href="ch2.xhtml"><text>x</text></a></svg>'));
    expect([...doc.querySelectorAll('image')].map((i) => i.getAttributeNS('http://www.w3.org/1999/xlink', 'href'))).toEqual(['1.png', '2.png']);
    expect(doc.querySelector('a')?.getAttribute('href')).toBe('ch2.xhtml');
    expect(doc.querySelector('a')?.hasAttributeNS('http://www.w3.org/1999/xlink', 'href')).toBe(false);
  });

  it('shows one of several ways to say a thing', () => {
    const doc = clean(page('<epub:switch><epub:case required-namespace="http://www.w3.org/1998/Math/MathML">formula</epub:case><epub:default>picture</epub:default></epub:switch>'));
    expect(doc.body.textContent).toBe('picture');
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
    const css = '@import url("more.css"); a{background:url("img/a%20b.png")} b{background:url("data:image/png;base64,AA==")} @font-face{src:url("data:font/woff2;base64,AA==")}';
    expect(cleanCss(css)).toBe(css);
    expect(cleanCss('@import "more.css" screen;')).toBe('@import url("more.css") screen;');
    expect(cleanCss("a{background:url( 'it\\'s (1).png' )}")).toBe('a{background:url("it%27s%20%281%29.png")}');
    expect(cleanCss('a{background:url("a (1).png")}')).toBe('a{background:url("a%20%281%29.png")}');
    expect(cleanCss('a{background:url(data:image/svg+xml,x)}')).toBe('a{background:url("data:,")}');
  });

  it.each([
    ['.a\\:b{color:red}', '.a\\00003ab{color:red}'],
    ['.\\31 23{color:red}', '.\\00003123{color:red}'],
    ['q::before{content:"\\201C \\A"}', 'q::before{content:"\u201c\\00000a"}'],
    ['q{content:"\\41 1"}', 'q{content:"A1"}'],
    ['q{content:"/*"} b{color:red}', 'q{content:"/*"} b{color:red}'],
    ['a{width:calc(1px - 2px);margin:-5px -.5em 1e-3px;color:#123;--x:-y}', 'a{width:calc(1px - 2px);margin:-5px -.5em 1e-3px;color:#123;--x:-y}'],
    ['li:nth-child(2n-1)>a+b~c,[href^="x"]{}', 'li:nth-child(2n-1)>a+b~c,[href^="x"]{}'],
    ['@namespace epub "http://www.idpf.org/2007/ops"; [epub|type~="note"]{}', '@namespace epub "http://www.idpf.org/2007/ops"; [epub|type~="note"]{}'],
    ['@namespace url(http://www.w3.org/1999/xhtml);', '@namespace "http://www.w3.org/1999/xhtml";'],
    ['@font-face{unicode-range:U+0025-00FF,u+4??}', '@font-face{unicode-range:U+0025-00FF,u+4??}'],
    ['@media (min-width:30em){a{color:red!important}}', '@media (min-width:30em){a{color:red!important}}'],
    ['a{}/* x */b{}', 'a{}/**/b{}'],
  ])('leaves what is in order as it means: %s', (css, written) => {
    expect(cleanCss(css)).toBe(written);
    expect(cleanCss(written)).toBe(written);
  });

  it('doesn\'t make a name out of one that only looks like it', () => {
    // `\37` is a 7, and `75rl(` is nothing.
    expect(cleanCss('p{background:\\37 5rl(x)}')).toBe('p{background:\\0000375rl(x)}');
  });

  it.each([
    `p{background:url("x);background:url(${LEAK})}")}`,
    `p{background:url("x\r);} p{background:url(${LEAK})}")}`,
    `p{content:"url(";background:url(${LEAK})}`,
    `p{content:"x\n;background:url(${LEAK})}`,
    `p{background:url(a"b);background:url(${LEAK})}`,
    `p{background:url(a\\) b);background:URL(${LEAK})}`,
    `@import url(${LEAK}) screen;`,
    `@import"${LEAK}";`,
  ])('writes no address that a simple search could read otherwise: %s', (css) => {
    const clean = cleanCss(css);
    // Each is found whole, and what is outside them names nothing.
    expect(clean.replace(/url\("[^"]*"\)/g, '')).not.toMatch(/leak|url\(/);
    expect(clean).not.toMatch(/@import\s*["']/);
    for (const [, inside] of clean.matchAll(/url\("([^"]*)"/g)) expect(inside).not.toMatch(/['()\\\s]/);
  });
});

describe('what is made to hold the browser up', () => {
  const css: Array<[string, string]> = [
    ['spaces in an address', `a{background:url(a${' '.repeat(300_000)}b)}`],
    ['digits', `a{width:${'1'.repeat(300_000)}`],
    ['open addresses', 'url('.repeat(100_000)],
    ['open comments', '/*'.repeat(200_000)],
    ['spaces after @import', `@import${' '.repeat(300_000)}`.repeat(2)],
    ['backslashes', '\\'.repeat(300_000)],
    ['quotes', '"\n'.repeat(150_000)],
  ];
  it.each(css)('a sheet of %s', (_, source) => {
    const start = performance.now();
    const clean = cleanCss(source);
    // What the engine does with it afterwards.
    clean.replace(/url\("([^"\n]*)"\)/g, '').replace(/(\d*\.?\d+)vw/gi, '');
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it.each([
    ['a name without an end', `<${'a'.repeat(300_000)}`],
    ['open signs', '<'.repeat(300_000)],
    ['open quotes', '<a "'.repeat(80_000)],
    ['elements that never end', `${'<div>'.repeat(40_000)}<p>text</p>`],
  ])('a page of %s', (_, source) => {
    const start = performance.now();
    cleanChapter(source, 'text/html', '');
    expect(performance.now() - start).toBeLessThan(2000);
  });
});
