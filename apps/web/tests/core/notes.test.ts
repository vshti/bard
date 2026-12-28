// @vitest-environment jsdom
/** Plan 4.4: which links are notes, and what those say. */
import { describe, expect, it } from 'vitest';
import { markOf, noteFrom } from '../../src/core/reading/notes';

const bodyOf = (html: string): HTMLElement =>
  new DOMParser().parseFromString(`<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><body>${html}</body></html>`, 'application/xhtml+xml').body ??
  (() => { throw new Error('no body'); })();
const link = (html: string): Element => bodyOf(html).querySelector('#l') ?? (() => { throw new Error('no link'); })();
const note = (from: string, html: string, id = 'n') => {
  const body = bodyOf(html);
  return noteFrom(link(from), body, body.querySelector(`#${id}`)!, 3);
};
const RAISED = '<p>Marit went<sup><a id="l" href="x">12</a></sup> on.</p>';

describe('the mark of a note', () => {
  it.each<[string, string, 0 | 1 | 2]>([
    ['says so', '<p>a <a id="l" epub:type="noteref" href="x">see this</a></p>', 2],
    ['says so by its role', '<p>a <a id="l" role="doc-noteref" href="x">3</a></p>', 2],
    ['a raised number', RAISED, 1],
    ['the raised part inside', '<p>a<a id="l" href="x"><sup>3</sup></a></p>', 1],
    ['a star, raised', '<p>a<sup><a id="l" href="x">*</a></sup></p>', 1],
    ['in brackets', '<p>a <a id="l" href="x">[4]</a></p>', 1],
    ['one of several ways back', '<p>^ <sup><a href="x">a</a></sup> <sup><a id="l" href="x">b</a></sup> The bell.</p>', 0],
    ['a number in a line of text', '<p>see page <a id="l" href="x">4</a></p>', 0],
    ['words', '<p>see <a id="l" href="x"><sup>chapter two</sup></a></p>', 0],
    ['the number of a note itself', '<p><sup><a id="l" href="x">12</a></sup> The bell.</p>', 0],
    ['the way back', '<p>a <a id="l" epub:type="backlink" href="x"><sup>1</sup></a></p>', 0],
    ['inside a note', '<aside epub:type="footnote"><p>As in<sup><a id="l" href="x">2</a></sup></p></aside>', 0],
  ])('%s', (_, html, kind) => expect(markOf(link(html))).toBe(kind));
  it.each<[string, string, 0 | 1]>([
    ['raised by an element around it', '<p>a<span style="vertical-align:super"><a id="l" href="x">1</a></span></p>', 1],
    ['raised by the one inside it', '<p>a<a id="l" href="x"><span style="vertical-align:4px">1</span></a></p>', 1],
    ['lowered', '<p>H<span style="vertical-align:sub"><a id="l" href="x">2</a></span>O</p>', 0],
  ])('%s', (_, html, kind) => {
    document.body.innerHTML = html; // only a page that shows has styles
    expect(markOf(document.querySelector('#l')!)).toBe(kind);
  });
});

describe('what a note says', () => {
  it('its paragraphs, without its number and the way back', () => {
    const got = note(RAISED, '<h1>Notes</h1><aside epub:type="endnote" id="n"><p><a href="b">12</a>. The <i>bell</i>.</p><p>Cast in 1702. <a href="b">↩</a></p></aside>');
    expect(got).toMatchObject({ mark: '12', paragraphs: ['The bell.', 'Cast in 1702.'], place: { chapter: 3 } });
    expect(got!.place.unit).toBeGreaterThan(0);
  });
  it('a paragraph with a number of its own', () => expect(note(RAISED, '<p>11. No.</p><p id="n">12. The bell. <a href="b">Back</a></p>')?.paragraphs).toEqual(['The bell.']));
  it('a number that belongs to the text stays', () => expect(note(RAISED, '<p id="n">1702 was cold.</p>')?.paragraphs).toEqual(['1702 was cold.']));
  it.each<[string, string, string[]]>([
    ['1', '<p id="n"><a href="b">1</a>. 1702 was cold.</p>', ['1702 was cold.']],
    ['19', '<p id="n"><a href="b">19</a> 1914–18, passim.</p>', ['1914–18, passim.']],
    ['19', '<p id="n">19 1914–18, passim.</p>', ['1914–18, passim.']],
    ['1', '<p id="n">1848. <a href="b">↩</a></p>', ['1848.']],
    ['12', '<p id="n">12.5 miles.</p>', ['12.5 miles.']],
    ['1', '<p id="n">[<a href="b">1</a>] (See there.)</p>', ['(See there.)']],
    ['1', '<p id="n"><a href="b">1</a> … and more.</p>', ['… and more.']],
    ['1', '<p id="n"><a href="b">1</a> ...and more.</p>', ['...and more.']],
    ['*', '<p id="n">* Ibid.</p>', ['Ibid.']],
  ])('number %s: %s', (mark, html, said) => expect(note(`<p>a<sup><a id="l" href="x">${mark}</a></sup></p>`, html)?.paragraphs).toEqual(said));
  it('of several paragraphs, when its element holds this one alone', () => {
    const one = '<div class="footnote"><p><a id="n"></a>[12] First.</p><p>Second.</p></div>';
    expect(note(RAISED, `${one}<div><p>[13] No.</p></div>`)?.paragraphs).toEqual(['First.', 'Second.']);
    expect(note(RAISED, '<div><p id="n">[12] First.</p><p>[13] No.</p></div>')?.paragraphs).toEqual(['First.']);
    expect(note(RAISED, '<div><p id="n">[12] First.</p><p id="m">No.</p></div>')?.paragraphs).toEqual(['First.']);
    expect(note(RAISED, '<div><p>Notes</p><p id="n">[12] First.</p><p>No.</p></div>')?.paragraphs).toEqual(['First.']);
  });
  it('of those in one paragraph, a line for each, this one', () => {
    const lines = '<p><a id="m1"></a>11 One.<br/><a id="n"></a>12 Two,<br/>and more.<br/><a id="m3"></a>13 Three.</p>';
    expect(note(RAISED, lines)?.paragraphs.join(' ')).toBe('Two, and more.');
    expect(note(RAISED.replace('12', '11'), lines, 'm1')?.paragraphs).toEqual(['One.']);
    expect(note(RAISED.replace('12', '13'), lines, 'm3')?.paragraphs).toEqual(['Three.']);
  });
  it('a line that begins with a year or a number is still of the same note', () => {
    expect(note(RAISED, '<p id="n">12 See Smith, Letters,<br/>1848, p. 3, and Jones.</p>')?.paragraphs.join(' ')).toBe('See Smith, Letters, 1848, p. 3, and Jones.');
    expect(note(RAISED, '<ul><li id="n"><p>12 A.<br/>1702 was cold.</p></li></ul>')?.paragraphs.join(' ')).toBe('A. 1702 was cold.');
  });
  it('found by an empty anchor before it', () => expect(note(RAISED, '<div><a id="n"></a><p>The bell.</p><p>Another.</p></div>')?.paragraphs).toEqual(['The bell.']));
  it('found by its number', () => expect(note(RAISED, '<p>11 No.</p><p><a id="n" href="b">12</a> The bell.</p>')?.paragraphs).toEqual(['The bell.']));
  it('a list, a row, and a term with what follows it', () => {
    expect(note(RAISED, '<ol><li>No.</li><li id="n"><p>The bell.</p></li></ol>')?.paragraphs).toEqual(['The bell.']);
    expect(note(RAISED, '<table><tr><td id="n"><a href="b">12</a></td><td>The bell.</td></tr></table>')?.paragraphs.join(' ')).toContain('The bell.');
    expect(note(RAISED, '<dl><dt id="n">12</dt><dd>The bell.</dd><dt>13</dt><dd>No.</dd></dl>')?.paragraphs.join(' ')).toMatch(/^The bell\.$/);
  });
  it('a plain word that leads to a note', () => {
    const words = '<p>see <a id="l" href="x">the bell</a></p>';
    expect(note(words, '<aside epub:type="footnote" id="n">Cast.</aside>')?.paragraphs).toEqual(['Cast.']);
    expect(note(words, '<p id="n">Cast.</p>')).toBeNull();
  });
  it('is followed: a heading, a chapter, too long, empty', () => {
    expect(note(RAISED, '<h2 id="n">Two</h2><p>x</p>')).toBeNull();
    expect(note(RAISED, `<p id="n">${'long '.repeat(1100)}</p>`)).toBeNull();
    expect(note(RAISED, '<p id="n"> </p>')).toBeNull();
    const body = bodyOf('<p>x</p>');
    expect(noteFrom(link(RAISED), body, body, 0)).toBeNull();
  });
});
