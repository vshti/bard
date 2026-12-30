/** The pictures of the open book. Looked for once they are asked for, and at hand while the book stays open. */
import { writable, type Readable } from 'svelte/store';
import type { EbookFiles } from '../../core/reading/ebookFiles';
import { findPictures, pictureBlob, type BookPicture, type FoundPictures } from '../../core/reading/pictures';
import type { Chapter } from '../../core/reading/units';

export interface BookPictures extends Readable<FoundPictures | null> {
  /** Again only when some chapters weren't on this device. */
  look(): void;
  /** An address to show it by, good until the book closes. */
  urlOf(picture: BookPicture): Promise<string>;
  close(): void;
}

export function createBookPictures(files: EbookFiles, chapters: () => Chapter[], cover: string | null): BookPictures {
  const store = writable<FoundPictures | null>(null);
  const closing = new AbortController();
  const urls = new Map<string, Promise<string>>();
  let state: 'new' | 'looking' | 'done' = 'new';

  return {
    subscribe: store.subscribe,
    look() {
      if (state !== 'new') return;
      state = 'looking';
      findPictures(files, chapters(), cover, closing.signal).then(
        (found) => {
          state = found.notHere ? 'new' : 'done';
          store.set(found);
        },
        () => void (state = 'new'),
      );
    },
    urlOf({ source, place }) {
      if ('data' in source) return Promise.resolve(source.data);
      const key = `${place.chapter}/${place.unit}`;
      let url = urls.get(key);
      if (!url) {
        url = pictureBlob(files, source).then((blob) => {
          closing.signal.throwIfAborted();
          return URL.createObjectURL(blob);
        });
        urls.set(key, url);
        url.catch(() => urls.delete(key)); // the connection can come back
      }
      return url;
    },
    close() {
      closing.abort();
      for (const url of urls.values()) void url.then((u) => URL.revokeObjectURL(u), () => {});
      urls.clear();
    },
  };
}
