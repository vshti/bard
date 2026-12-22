/**
 * Plan 1.2 Task 13 (M12): a small Markdown → HTML converter for the bundled
 * setup guide, run at build time by `markdownHtml()` (a Vite plugin). It
 * covers what the guide uses — headings, paragraphs, block quotes, ordered
 * and unordered lists (nested by indentation), tables, bold, inline code,
 * [links](url) and bare https:// links — and escapes everything else. No
 * dependency.
 */
import { readFileSync } from 'node:fs';
import type { Plugin } from 'vite';

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Inline formatting: code spans first (their contents stay literal), then links and bold. */
function inline(text: string): string {
  const parts = text.split(/(`[^`]*`)/);
  return parts
    .map((part) => {
      if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      let s = escapeHtml(part);
      const links: string[] = [];
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) => {
        links.push(`<a href="${url}">${label}</a>`);
        return `\u0000${links.length - 1}\u0000`;
      });
      s = s.replace(/https?:\/\/[^\s<)]+[^\s<).,;:!?]/g, (url) => {
        links.push(`<a href="${url}">${url}</a>`);
        return `\u0000${links.length - 1}\u0000`;
      });
      s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => links[Number(i)]!);
    })
    .join('');
}

interface ListItem {
  indent: number;
  ordered: boolean;
  text: string;
}

function renderList(items: ListItem[]): string {
  let html = '';
  const stack: Array<{ indent: number; ordered: boolean }> = [];
  for (const item of items) {
    while (stack.length && item.indent < stack[stack.length - 1]!.indent) {
      const top = stack.pop()!;
      html += `</li></${top.ordered ? 'ol' : 'ul'}>`;
    }
    const top = stack[stack.length - 1];
    if (!top || item.indent > top.indent) {
      stack.push({ indent: item.indent, ordered: item.ordered });
      html += `<${item.ordered ? 'ol' : 'ul'}><li>`;
    } else {
      html += '</li><li>';
    }
    html += inline(item.text);
  }
  while (stack.length) {
    const top = stack.pop()!;
    html += `</li></${top.ordered ? 'ol' : 'ul'}>`;
  }
  return html;
}

function cells(row: string): string[] {
  return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.trim() === '') {
      i++;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      out.push(`<h${level}>${inline(heading[2]!)}</h${level}>`);
      i++;
      continue;
    }
    if (line.startsWith('>')) {
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.startsWith('>')) quote.push(lines[i++]!.replace(/^>\s?/, ''));
      out.push(`<blockquote><p>${inline(quote.join(' '))}</p></blockquote>`);
      continue;
    }
    if (/^\s*\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1]!)) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i]!)) rows.push(cells(lines[i++]!));
      out.push(
        `<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table>`,
      );
      continue;
    }
    const listRe = /^(\s*)([-*]|\d+\.)\s+(.*)$/;
    if (listRe.test(line)) {
      const items: ListItem[] = [];
      while (i < lines.length && listRe.test(lines[i]!)) {
        const m = listRe.exec(lines[i++]!)!;
        items.push({ indent: m[1]!.length, ordered: /\d/.test(m[2]!), text: m[3]! });
      }
      out.push(renderList(items));
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() !== '' && !/^(#{1,6}\s|>|\s*\||\s*([-*]|\d+\.)\s)/.test(lines[i]!)) {
      para.push(lines[i++]!.trim());
    }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

/** `import html from './x.md?html'` → the converted HTML string. */
export function markdownHtml(): Plugin {
  return {
    name: 'markdown-html',
    enforce: 'pre',
    load(id) {
      const [file, query] = id.split('?');
      if (query !== 'html' || !file!.endsWith('.md')) return null;
      this.addWatchFile(file!);
      return `export default ${JSON.stringify(markdownToHtml(readFileSync(file!, 'utf8')))};`;
    },
  };
}
