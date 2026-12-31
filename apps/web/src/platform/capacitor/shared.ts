/** Files that another Android app shares with Bard. The native part reads them, a piece at a time. */
import { base64ToBytes } from '../../core/library/covers';
import type { Incoming } from '../../core/library/adding';
import type { SharedFiles } from '../types';
import type { BardPlugin } from './bridge';
import type { NativeLink } from './nativeLink';
import { PIECE } from './pdf';

export function sharedFiles(plugin: Pick<BardPlugin, 'sharedFiles' | 'readShared' | 'dropShared'>, link: () => NativeLink): SharedFiles {
  return {
    async now() {
      const { id, files } = await plugin.sharedFiles();
      if (files.length === 0) return null;
      const shared: Incoming[] = files.map(({ name, size }, file) => ({
        name,
        size,
        folders: [],
        async piece(from, length) {
          const parts: Uint8Array<ArrayBuffer>[] = [];
          for (let at = from; at < from + length; at += PIECE) {
            const { base64 } = await plugin.readShared({ id, file, at, length: Math.min(PIECE, from + length - at) });
            parts.push(base64ToBytes(base64));
          }
          return new Blob(parts);
        },
      }));
      return { files: shared, drop: () => void plugin.dropShared({ id }).catch(() => {}) };
    },
    onNew: (cb) => link().on('shared', cb),
  };
}
