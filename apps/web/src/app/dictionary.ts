/**
 * Plan 4.4: looking words up: at Wiktionary and Wikipedia when there is a connection, and in dictionaries that the
 * reader put in a Drive folder named "Dictionaries" and keeps on this device.
 */
import { writable, type Readable } from 'svelte/store';
import { formsOf, lookUp as lookUpIn, readInfo, type Info, type StarDict } from '../core/dictionary/starDict';
import { define, pictureOf, type Entry, type Picture } from '../core/dictionary/wikimedia';
import type { DriveClient } from '../core/drive/driveClient';
import type { DriveNode } from '../core/types';
import type { KeyValueStore } from '../platform/types';

export interface KeptDictionary {
  id: string;
  name: string;
  words: number;
  /** On this device. */
  bytes: number;
}
export interface FoundDictionary {
  id: string;
  name: string;
  /** To be fetched. */
  bytes: number;
  files: { ifo: DriveNode; idx: DriveNode; dict: DriveNode; syn?: DriveNode };
}
export interface Lookup {
  /** Of the dictionaries on this device. Never rejects. */
  own: Promise<Entry[]>;
  /** Null: turned off. Empty: there is no such word. Rejects without an answer. */
  online: Promise<Entry[] | null>;
  /** Never rejects. */
  picture: Promise<Picture | null>;
}
export type KeepProblem = 'offline' | 'large' | 'full' | 'damaged';
export class KeepError extends Error {
  constructor(readonly why: KeepProblem) {
    super(`This dictionary can't be kept: ${why}`);
    this.name = 'KeepError';
  }
}

export interface Dictionary {
  isOnline: Readable<boolean>;
  setOnline(on: boolean): Promise<void>;
  kept: Readable<KeptDictionary[]>;
  /** What is stored on this device. Never rejects. */
  load(): Promise<void>;
  findInDrive(): Promise<FoundDictionary[]>;
  /** Fetches it and unpacks it. `onProgress`: 0 to 1. Rejects with `KeepError`, with nothing kept. */
  keep(found: FoundDictionary, signal: AbortSignal, onProgress: (share: number) => void): Promise<void>;
  drop(id: string): Promise<void>;
  lookUp(word: string, language: string, signal: AbortSignal): Lookup;
}

export const FOLDER = 'Dictionaries';
const LIST = 'dictionaries';
const ONLINE = 'dictionary-online';
type Part = 'index' | 'synonyms' | 'texts';
const PARTS: Part[] = ['index', 'synonyms', 'texts'];
const keyOf = (id: string, part: Part): string => `dictionary/${id}/${part}`;
const PIECE = 8 * 1024 * 1024;
const LARGEST = 300 * 1024 * 1024;
/** The index is searched in memory. */
const LARGEST_INDEX = 80 * 1024 * 1024;
const MOST_FOLDERS = 60;
/** So long after the last word a dictionary's index stays in memory. */
const IN_MEMORY_MS = 120_000;

interface Kept extends KeptDictionary {
  info: Info;
}

const endsWith = (name: string, ...ends: string[]): string | null => {
  const lower = name.toLowerCase();
  const end = ends.find((e) => lower.endsWith(e));
  return end ? name.slice(0, -end.length) : null;
};

/** Unpacked when it is packed; its size on the way is what counts, whatever the file says. */
async function unpacked(file: Blob, most: number): Promise<Blob> {
  const [a, b] = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (a !== 0x1f || b !== 0x8b) {
    if (file.size > most) throw new KeepError('large');
    return file;
  }
  const parts: Blob[] = [];
  let some: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  let waiting = 0;
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  for (;;) {
    const { done, value } = await reader.read().catch(() => {
      throw new KeepError('damaged');
    });
    if (done) break;
    size += value.length;
    if (size > most) {
      void reader.cancel().catch(() => {});
      throw new KeepError('large');
    }
    some.push(value);
    waiting += value.length;
    if (waiting > PIECE) {
      parts.push(new Blob(some)); // the browser can put it on the disk
      some = [];
      waiting = 0;
    }
  }
  return new Blob([...parts, ...some]);
}

export function createDictionary(deps: {
  local: KeyValueStore;
  drive: Pick<DriveClient, 'findFolders' | 'listChildren' | 'readText' | 'readRange'>;
  /** The browser's own: nothing of Drive goes along. */
  webFetch: typeof fetch;
}): Dictionary {
  const { local, drive, webFetch } = deps;
  const isOnline = writable(true);
  const kept = writable<KeptDictionary[]>([]);
  let list: Kept[] = [];
  let online = true;
  let loading: Promise<boolean> | null = null;

  const show = (): void => kept.set(list.map(({ id, name, words, bytes }) => ({ id, name, words, bytes })));
  /** False when this device doesn't give it now: then nobody can know what was turned off, or what is kept. */
  const ready = (): Promise<boolean> =>
    (loading ??= (async () => {
      const found = await Promise.all([local.get<unknown>(LIST), local.get<unknown>(ONLINE)]).catch(() => null);
      if (!found) {
        loading = null; // the next one tries again
        return false;
      }
      const [stored, on] = found;
      list = Array.isArray(stored) ? (stored as Kept[]).filter((k) => typeof k?.id === 'string' && typeof k.name === 'string' && typeof k.info === 'object' && k.info !== null) : [];
      online = on !== false;
      isOnline.set(online);
      show();
      return true;
    })());

  // ---- in memory while words are looked up
  const open = new Map<string, Promise<StarDict | null>>();
  let closing: ReturnType<typeof setTimeout> | undefined;
  function opened(k: Kept): Promise<StarDict | null> {
    clearTimeout(closing);
    closing = setTimeout(() => open.clear(), IN_MEMORY_MS);
    let coming = open.get(k.id);
    if (!coming) {
      coming = (async () => {
        const [index, synonyms, texts] = await Promise.all(PARTS.map((p) => local.get<Blob>(keyOf(k.id, p))));
        if (!index || !texts) return null;
        const bytes = async (b: Blob): Promise<Uint8Array> => new Uint8Array(await b.arrayBuffer());
        return { info: k.info, index: await bytes(index), synonyms: synonyms ? await bytes(synonyms) : null, texts };
      })();
      coming.catch(() => open.delete(k.id));
      open.set(k.id, coming);
    }
    return coming;
  }

  async function forget(id: string): Promise<void> {
    open.delete(id);
    for (const part of PARTS) await local.del(keyOf(id, part)).catch(() => {});
  }

  async function fetchFile(node: DriveNode, signal: AbortSignal, onBytes: (n: number) => void): Promise<Blob> {
    const size = Number(node.size) || 0;
    const parts: Blob[] = [];
    for (let at = 0; at < size; at += PIECE) {
      signal.throwIfAborted();
      const bytes = await drive.readRange(node.id, at, Math.min(PIECE, size - at), signal);
      if (!bytes.length) throw new KeepError('damaged');
      parts.push(new Blob([new Uint8Array(bytes)]));
      onBytes(bytes.length);
    }
    return new Blob(parts);
  }

  return {
    isOnline: { subscribe: isOnline.subscribe },
    async setOnline(on) {
      await ready();
      online = on;
      isOnline.set(on);
      await local.set(ONLINE, on);
    },
    kept: { subscribe: kept.subscribe },
    load: () => ready().then(() => {}),

    async findInDrive() {
      const folders = (await drive.findFolders(FOLDER)).map((f) => f.id);
      const out: FoundDictionary[] = [];
      for (let i = 0; i < Math.min(folders.length, MOST_FOLDERS); i++) {
        const files = await drive.listChildren(folders[i]!);
        for (const f of files) if (f.isFolder && !folders.includes(f.id)) folders.push(f.id);
        for (const ifo of files) {
          const base = endsWith(ifo.name, '.ifo');
          if (base === null) continue;
          const beside = (...ends: string[]): DriveNode | undefined => files.find((f) => !f.isFolder && endsWith(f.name, ...ends) === base);
          const [idx, dict, syn] = [beside('.idx.gz', '.idx'), beside('.dict.dz', '.dict'), beside('.syn.dz', '.syn.gz', '.syn')];
          if (!idx || !dict) continue;
          const bytes = [idx, dict, syn].reduce((sum, f) => sum + (Number(f?.size) || 0), 0);
          out.push({ id: ifo.id, name: base, bytes, files: { ifo, idx, dict, ...(syn ? { syn } : {}) } });
        }
      }
      return out.sort((a, b) => a.name.localeCompare(b.name));
    },

    async keep(found, signal, onProgress) {
      if (!(await ready())) throw new KeepError('full');
      const { ifo, idx, dict, syn } = found.files;
      if (found.bytes > LARGEST) throw new KeepError('large');
      let come = 0;
      const onBytes = (n: number): void => onProgress(Math.min(1, (come += n) / Math.max(1, found.bytes)));
      const { id } = found;
      try {
        const info = readInfo(await drive.readText(ifo.id));
        if (!info) throw new KeepError('damaged');
        const index = await unpacked(await fetchFile(idx, signal, onBytes), LARGEST_INDEX);
        const synonyms = syn ? await unpacked(await fetchFile(syn, signal, onBytes), LARGEST_INDEX) : null;
        const texts = await unpacked(await fetchFile(dict, signal, onBytes), LARGEST);
        if (!index.size || !texts.size) throw new KeepError('damaged');
        signal.throwIfAborted();
        try {
          await local.set(keyOf(id, 'index'), index);
          if (synonyms) await local.set(keyOf(id, 'synonyms'), synonyms);
          await local.set(keyOf(id, 'texts'), texts);
          const next = [...list.filter((k) => k.id !== id), { id, name: info.name, words: info.words, bytes: index.size + texts.size + (synonyms?.size ?? 0), info }];
          await local.set(LIST, next);
          list = next;
        } catch {
          throw new KeepError('full');
        }
        open.delete(id);
        show();
      } catch (err) {
        if (!list.some((k) => k.id === id)) await forget(id);
        if (err instanceof KeepError || signal.aborted) throw err;
        throw new KeepError('offline');
      }
    },

    async drop(id) {
      if (!(await ready())) throw new Error('The list of dictionaries could not be read');
      const next = list.filter((k) => k.id !== id);
      await local.set(LIST, next);
      list = next;
      show();
      await forget(id);
    },

    lookUp(word, language, signal) {
      const own = (async () => {
        await ready();
        const forms = formsOf(word, language || 'en');
        const all = await Promise.all(
          list.map(async (k): Promise<Entry[]> => {
            try {
              const dictionary = await opened(k);
              const found = dictionary ? await lookUpIn(dictionary, forms) : [];
              return found.map((f) => ({ word: f.word, language: '', meanings: [{ kind: '', texts: [{ text: f.text }], more: 0 }], source: k.name }));
            } catch {
              return []; // the others may have it
            }
          }),
        );
        return all.flat();
      })();
      const asked = ready().then((isRead) => {
        if (!isRead) throw new Error('Whether words may be looked up online could not be read');
        return online ? define(word, language, webFetch, signal) : null;
      });
      const picture = asked.then((entries) => (entries?.length ? pictureOf(entries, language, webFetch, signal) : null)).catch(() => null);
      return { own, online: asked, picture };
    },
  };
}
