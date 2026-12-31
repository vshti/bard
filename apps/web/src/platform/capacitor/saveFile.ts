/** Android's WebView downloads nothing that a page has made, so the native part asks where a file goes. */
import { bytesToBase64 } from '../../core/library/covers';
import type { BardPlugin } from './bridge';
import { PIECE } from './pdf';

export function fileSaver(plugin: Pick<BardPlugin, 'putFile' | 'saveFile'>): (name: string, file: Blob) => Promise<boolean> {
  return async (name, file) => {
    for (let at = 0; at < file.size; at += PIECE) {
      const bytes = new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer());
      await plugin.putFile({ first: at === 0, base64: bytesToBase64(bytes) });
    }
    return (await plugin.saveFile({ name, type: file.type })).saved;
  };
}
