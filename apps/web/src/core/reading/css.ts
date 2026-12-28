/**
 * A book's style sheet, read as a browser reads it (CSS Syntax 3) and written
 * anew. Addresses come out in one shape only, `url("…")` with nothing in them
 * that could end it, and a text such as `content` never holds that shape: what
 * the reading engine finds with a simple search is all there is.
 */

const HEX = /[0-9a-f]/i;
const SPACE = /[ \t\n\r\f]/;
const NAME_CHAR = /[\w\-\u0080-\uffff]/;
const NUMBER_CHAR = /[0-9.]/;

/** Other ways to name an address, or to run something: no browser knows the name that is written instead. */
const SWITCHED_OFF = /^(?:-webkit-|-moz-)?(?:image-set|cross-fade|image|src|expression|element)$/i;
const SWITCHED_OFF_PROPERTY = /^(?:-moz-binding|behaviou?r)$/i;

export const EMPTY_ADDRESS = 'data:,';

/** Nothing that ends an address, wherever it is written. */
const encodeAddress = (address: string): string =>
  // eslint-disable-next-line no-control-regex
  address.replace(/["'()\\<>\u0000-\u0020\u007f]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`);

const hex = (c: string): string => `\\${c.codePointAt(0)!.toString(16).padStart(6, '0')}`;
const writeName = (name: string): string =>
  name.replace(/[^\w\-\u0080-\uffff]/g, hex).replace(/^(-?)([0-9])/, (_, dash: string, digit: string) => dash + hex(digit));
// eslint-disable-next-line no-control-regex
const writeText = (text: string): string => `"${text.replace(/["'\\()@<>\u0000-\u001f\u007f]/g, hex)}"`;

/**
 * `address` says what to write for an address: an empty one where it may not
 * be used. Reads each character once or twice, however broken the sheet is.
 */
export function rewriteCss(css: string, address: (url: string) => string): string {
  const out: string[] = [];
  const { length } = css;
  let i = 0;
  /** In `@import …;` a text is an address, in `@namespace …;` an address is only a name. */
  let rule = '';

  const isEscape = (at: number): boolean => css[at] === '\\' && at + 1 < length && !/[\n\r\f]/.test(css[at + 1]!);
  /** The sign written as `\…` at `i`, which goes past it. */
  const escaped = (): string => {
    i++;
    let digits = '';
    while (digits.length < 6 && i < length && HEX.test(css[i]!)) digits += css[i++];
    if (digits) {
      if (css[i] === '\r' && css[i + 1] === '\n') i += 2;
      else if (i < length && SPACE.test(css[i]!)) i++;
      const code = parseInt(digits, 16);
      return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code);
    }
    const char = String.fromCodePoint(css.codePointAt(i)!);
    i += char.length;
    return char;
  };
  const name = (): string => {
    const parts: string[] = [];
    while (i < length) {
      if (NAME_CHAR.test(css[i]!)) parts.push(css[i++]!);
      else if (isEscape(i)) parts.push(escaped());
      else break;
    }
    return parts.join('');
  };
  /** Whether a name starts at `i`: a sign before a number, or alone in `calc(…)`, is none. */
  const startsName = (): boolean =>
    i < length && (isEscape(i) || (NAME_CHAR.test(css[i]!) && (css[i] !== '-' || isEscape(i + 1) || (i + 1 < length && /[a-z_\-\u0080-\uffff]/i.test(css[i + 1]!)))));
  const skipSpace = (): void => {
    while (i < length && SPACE.test(css[i]!)) i++;
  };
  /** The text in quotes at `i`; null when a line ends inside, and what follows is no longer part of it. */
  const quoted = (): string | null => {
    const quote = css[i++];
    const parts: string[] = [];
    while (i < length) {
      const c = css[i]!;
      if (c === quote) {
        i++;
        break;
      }
      if (/[\n\r\f]/.test(c)) return null;
      if (c === '\\') {
        if (i + 1 >= length) i++;
        else if (isEscape(i)) parts.push(escaped());
        else i += css[i + 1] === '\r' && css[i + 2] === '\n' ? 3 : 2;
      } else {
        parts.push(c);
        i++;
      }
    }
    return parts.join('');
  };
  const writeAddress = (url: string): void => {
    if (rule === 'namespace') out.push(writeText(url));
    else out.push(`url("${encodeAddress(address(url.trim()))}")`);
  };
  /** After `url(`. */
  const urlArgument = (): void => {
    skipSpace();
    if (css[i] === '"' || css[i] === "'") {
      const url = quoted();
      skipSpace();
      if (url !== null && (i >= length || css[i] === ')')) {
        i++;
        return writeAddress(url);
      }
    } else {
      const parts: string[] = [];
      while (i < length) {
        const c = css[i]!;
        if (c === ')') break;
        if (SPACE.test(c)) {
          skipSpace();
          break;
        }
        if (/["'(]/.test(c) || (c === '\\' && !isEscape(i))) break;
        parts.push(c === '\\' ? escaped() : (i++, c));
      }
      if (i >= length || css[i] === ')') {
        i++;
        return writeAddress(parts.join(''));
      }
    }
    // A broken one: gone up to its end.
    while (i < length && css[i] !== ')') i += isEscape(i) ? 2 : 1;
    i++;
    writeAddress(EMPTY_ADDRESS);
  };

  while (i < length) {
    const c = css[i]!;
    if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      i = end < 0 ? length : end + 2;
      // Nothing in between, but not one word either.
      out.push('/**/');
    } else if (SPACE.test(c)) {
      const from = i;
      skipSpace();
      out.push(/[\n\r\f]/.test(css.slice(from, i)) ? '\n' : ' ');
    } else if (c === '"' || c === "'") {
      const text = quoted();
      if (rule === 'import') writeAddress(text ?? EMPTY_ADDRESS);
      else out.push(text === null ? '""' : writeText(text));
    } else if (NUMBER_CHAR.test(c)) {
      // Numbers of any length are the same to a browser after so many digits.
      const from = i;
      while (i < length && NUMBER_CHAR.test(css[i]!)) i++;
      out.push(css.slice(from, Math.min(i, from + 40)));
      // The unit, which may be hidden behind an escape.
      if (startsName()) out.push(writeName(name()));
    } else if (c === '@') {
      i++;
      const word = name();
      rule = /^(?:import|namespace)$/i.test(word) ? word.toLowerCase() : '';
      out.push('@', writeName(word));
      if (rule && css[i] !== ' ') out.push(' ');
    } else if (c === '#') {
      i++;
      const word = name();
      // `#123` is a colour, and needs no escape at its start.
      out.push('#', /^[0-9a-f]+$/i.test(word) ? word : writeName(word));
    } else if (startsName()) {
      const word = name();
      if (css[i] === '(') {
        i++;
        if (/^url(?:-prefix)?$/i.test(word)) urlArgument();
        else out.push(SWITCHED_OFF.test(word) ? 'bard-none' : writeName(word), '(');
      } else out.push(SWITCHED_OFF_PROPERTY.test(word) ? 'bard-none' : writeName(word));
    } else {
      i++;
      if (c === ';' || c === '{' || c === '}') rule = '';
      if (c !== '\\' && c !== '\0') out.push(c);
    }
  }
  return followReader(out.join(''));
}

const KEYWORDS: Record<string, string> = { 'xx-small': '0.5625', 'x-small': '0.625', small: '0.8125', medium: '1', large: '1.125', 'x-large': '1.5', 'xx-large': '2' };

/**
 * What the book fixes and the reader chooses (plan 4.2 Task 5): sizes in
 * pixels, points or words become parts of the page's size, and even or left
 * edges follow `--bard-align` when the page sets it, and small sizes `--bard-least`. First letters and lines
 * have no colours of their own: undone by the page's sheet, as all other colours
 * are, they would make a long chapter a fifth slower to lay out.
 */
function followReader(css: string): string {
  const scaled = (all: string, start: string, n: string, unit: string): string => {
    const px = parseFloat(n) * (unit.toLowerCase() === 'pt' ? 4 / 3 : 1);
    return Number.isFinite(px) ? `${start}${Math.round((px / 16) * 1e4) / 1e4}rem` : all;
  };
  return css
    .replace(/(:first-(?:letter|line)\b[^{};]{0,300}\{)([^{}]{1,4000})/gi, (_, start: string, rules: string) =>
      start + rules.replace(/(^|[;\s])(?:color|background[a-z-]{0,20}|text-shadow|-webkit-text-fill-color)(?=\s{0,9}:)/gi, '$1--bard-own'))
    .replace(/(\bfont\s{0,9}:[^;{}]{0,80}?\s?\b)(\d{1,4}(?:\.\d{0,40})?)(px|pt)\b/gi, scaled)
    .replace(/(\bfont-size\s{0,9}:\s{0,9})(\d{0,4}(?:\.\d{0,40})?)(px|pt)\b/gi, scaled)
    .replace(/(\bfont-size\s{0,9}:\s{0,9})(xx-small|x-small|small|medium|large|x-large|xx-large)(?![\w-])/gi, (_, start: string, word: string) => `${start}${KEYWORDS[word.toLowerCase()]}rem`)
    // Small ones are never smaller than the reader allows (plan 4.3.1).
    .replace(/(\bfont-size\s{0,9}:\s{0,9})smaller(?![\w-])/gi, '$1.83em')
    .replace(/(\bfont-size\s{0,9}:\s{0,9})((?!0?\.?0{1,9}(?:r?em|%))(?:0?\.\d{1,40}r?em|\d{1,2}(?:\.\d{0,40})?%))(?![\w-])/gi, '$1max(var(--bard-least,0px),$2)')
    .replace(/(\bfont\s{0,9}:(?:[^;{}]{0,80}?\s)?)(0?\.\d{1,40}r?em|\d{1,2}(?:\.\d{0,40})?%)(?=[\s/])/gi, '$1max(var(--bard-least,0px),$2)')
    .replace(/(\btext-align\s{0,9}:\s{0,9})(justify|left|start)(?![\w-])/gi, (_, start: string, edge: string) => `${start}var(--bard-align,${edge.toLowerCase()})`);
}
