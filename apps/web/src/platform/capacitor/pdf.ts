/** Plan 6.4: Android's WebView shows no PDF, so the native part draws its pages. */
import { base64ToBytes, bytesToBase64 } from '../../core/library/covers';
import type { PdfPages } from '../types';
import type { BardPlugin } from './bridge';

/** The bridge takes text only, and holds each call in memory as a whole. */
export const PIECE = 1024 * 1024;

export function pdfReader(plugin: Pick<BardPlugin, 'putPdf' | 'openPdf' | 'pdfPage' | 'closePdf'>): (file: Blob) => Promise<PdfPages> {
  let last = 0;
  return async (file) => {
    // Also different from those before a reload.
    const doc = (last = Math.max(last + 1, Date.now()));
    const close = (): void => void plugin.closePdf({ doc }).catch(() => {});
    try {
      for (let at = 0; at < file.size; at += PIECE) {
        const bytes = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
        await plugin.putPdf({ doc, first: at === 0, base64: bytesToBase64(bytes) });
      }
      const { pages } = await plugin.openPdf({ doc });
      return {
        count: pages,
        page: async (page, width) => new Blob([base64ToBytes((await plugin.pdfPage({ doc, page, width })).base64)], { type: 'image/jpeg' }),
        close,
      };
    } catch (err) {
      close();
      throw err;
    }
  };
}
