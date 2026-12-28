// @vitest-environment jsdom
/** Plan 4.3 Task 1: an EPUB's timing files. */
import { describe, expect, it } from 'vitest';
import { clockMs, parseSmil } from '../../../src/core/epub/smil';

const file = (body: string): string => `<?xml version="1.0"?><s:smil xmlns:s="http://www.w3.org/ns/SMIL" xmlns:epub="http://www.idpf.org/2007/ops"><s:body>${body}</s:body></s:smil>`;
const par = (text: string, audio: string): string => `<s:par><s:text src="${text}"/><s:audio ${audio}/></s:par>`;

describe('a timing file', () => {
  it('gives its pieces in order, however deep they lie', () => {
    const source = file(`<s:seq epub:textref="../text/a.xhtml">${par('../text/a.xhtml#s1', 'src="../audio/one%20two.mp3" clipBegin="0:00:01.500" clipEnd="2.25s"')}
      <s:seq>${par('../text/a.xhtml#s2', 'src="../audio/one%20two.mp3" clipBegin="2250ms"')}</s:seq></s:seq>`);
    expect(parseSmil(source, 'OEBPS/smil/a.smil')).toEqual([
      { text: 'OEBPS/text/a.xhtml', id: 's1', audio: 'OEBPS/audio/one two.mp3', beginMs: 1500, endMs: 2250 },
      { text: 'OEBPS/text/a.xhtml', id: 's2', audio: 'OEBPS/audio/one two.mp3', beginMs: 2250, endMs: null },
    ]);
  });

  it('leaves out what has no words, no sound or no sense', () => {
    const good = 'src="a.mp3" clipBegin="1s" clipEnd="2s"';
    const source = file([
      par('a.xhtml', good), par('a.xhtml#x', 'clipBegin="1s"'), '<s:par><s:text src="a.xhtml#x"/></s:par>', par('a.xhtml#x', 'src="a.mp3" clipBegin="3s" clipEnd="2s"'),
      par('a.xhtml#x', 'src="a.mp3" clipBegin="soon"'), par('a.xhtml#x', 'src="a.mp3" clipBegin="99999999h"'), par('a.xhtml#x', good),
    ].join(''));
    expect(parseSmil(source, 'a.smil')).toHaveLength(1);
    expect(parseSmil('<smil><body>', 'a.smil')).toEqual([]);
    expect(parseSmil('', 'a.smil')).toEqual([]);
  });

  it.each([['1:02:03.4', 3_723_400], ['02:03', 123_000], ['5.5h', 19_800_000], ['30min', 1_800_000], ['900ms', 900], ['12', 12_000], ['x', undefined], ['-1s', undefined]])('%s', (value, ms) => {
    expect(clockMs(value)).toBe(ms);
  });
});
