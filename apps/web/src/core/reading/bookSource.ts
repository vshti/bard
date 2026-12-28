/** What the reading engine gets to see of an EPUB: everything for the page is cleaned first (plan 4.2). */
import type { EpubSource } from '../../vendor/foliate-js/epub';
import { cleanChapter, cleanCss, cleanSvg } from './clean';
import { chapterType } from './bookText';
import type { EbookFiles } from './ebookFiles';

export function bookSource(files: Pick<EbookFiles, 'has' | 'size' | 'text' | 'blob'>): EpubSource {
  return {
    async loadText(path, type) {
      if (type === undefined) return files.has(path) ? files.text(path) : null;
      const text = await files.text(path);
      if (type === 'text/css') return cleanCss(text);
      if (type === 'image/svg+xml') return cleanSvg(text);
      return cleanChapter(text, chapterType(path));
    },
    loadBlob: (path) => files.blob(path),
    getSize: (path) => files.size(path),
  };
}
