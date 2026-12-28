// @vitest-environment jsdom
/** Plan 4.4: which word a finger holds. */
import { describe, expect, it } from 'vitest';
import { wordIn } from '../../src/ui/reader/wordAt';

/** `|` in the HTML is where the finger is. */
function held(html: string): { word: string; text: string } | null {
  const { body } = new DOMParser().parseFromString(html, 'text/html');
  const walk = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    const at = n.nodeValue!.indexOf('|');
    if (at < 0) continue;
    n.nodeValue = n.nodeValue!.replace('|', '');
    const found = wordIn(body, n, at);
    return found && { word: found.word, text: found.range.toString() };
  }
  throw new Error('no finger');
}

describe('the word', () => {
  it('of a script without spaces, not the whole clause', () => {
    expect(held('<p>彼は静かな港|で古い船を見ていた。</p>')?.word.length).toBeLessThan(4);
    expect(held('<p>彼は静かな|港で古い船を見ていた。</p>')?.word).toBe('港');
  });
  it.each([
    ['<p>the har|bour, at night</p>', 'harbour'],
    ['<p>the |harbour</p>', 'harbour'],
    ['<p>the harbour|, at</p>', 'harbour'],
    ['<p>“I don’|t know”</p>', 'don’t'],
    ['<p>a well-kn|own place</p>', 'well-known'],
    ['<p>dogs|’ home</p>', 'dogs'],
    ['<p><b>W|</b>ord of</p>', 'Word'],
    ['<p><b>W</b>o<i>r|d</i> of</p>', 'Word'],
    ['<p>one<br>tw|o</p>', 'two'],
    ['<div>one<p>two</p>thr|ee</div>', 'three'],
    ['<p>Übergröß|e</p>', 'Übergröße'],
    ['<p>год|ы шли</p>', 'годы'],
    ['<p>cafe|\u0301 au lait</p>', 'café'],
  ])('%s', (html, word) => expect(held(html)?.word).toBe(word));
  it('soft hyphens go from the word, and stay on the page', () => {
    expect(held('<p>light\u00adho|use</p>')).toEqual({ word: 'lighthouse', text: 'light\u00adhouse' });
  });
  it.each(['<p>one | two</p>', '<p>in 18|72 he</p>', '<p>— |—</p>', `<p>${'a'.repeat(80)}|</p>`])('none: %s', (html) => expect(held(html)).toBeNull());
});
