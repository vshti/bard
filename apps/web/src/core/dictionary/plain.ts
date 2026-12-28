/** Text of HTML that anyone may have written. It is read in a document that shows nothing, loads nothing and runs nothing. */
const LEFT_OUT = 'script,style,template,noscript,head,audio,video,iframe,object';
const BLOCKS = new Set(['P', 'DIV', 'LI', 'DD', 'DT', 'TR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'UL', 'OL', 'DL', 'TABLE', 'HR', 'PRE', 'K', 'DEF', 'EX', 'SECTION', 'ASIDE', 'ARTICLE', 'FIGURE']);

const parsed = (html: string): HTMLElement => new DOMParser().parseFromString(`<body>${html}`, 'text/html').body;

function textIn(node: Node, out: string[]): void {
  for (const child of node.childNodes) {
    if (child.nodeType === 3) out.push(child.nodeValue!.replace(/\s+/g, ' '));
    else if (child.nodeType === 1) {
      const e = child as Element;
      if (e.matches(LEFT_OUT)) continue;
      const name = e.localName.toUpperCase();
      if (name === 'BR') out.push('\n');
      else if (BLOCKS.has(name)) {
        out.push('\n');
        textIn(e, out);
        out.push('\n');
      } else textIn(e, out);
    }
  }
}

/** Lines without the characters that turn the direction of what follows. */
export const tidy = (text: string): string =>
  text
    .replace(/[\u202a-\u202e\u2066-\u2069\u00ad]/g, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n[ \n]*/g, '\n')
    .trim();

/** Blocks and breaks become new lines. */
export function linesOf(root: Node): string {
  const out: string[] = [];
  textIn(root, out);
  return tidy(out.join(''));
}
export const plainText = (html: string): string => linesOf(parsed(html));
export const bodyOf = parsed;
