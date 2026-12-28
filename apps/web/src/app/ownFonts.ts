/**
 * The reader's own font files (plan 4.3.1): on this device, and in Drive's app data for the others. Bookerly comes only
 * this way, as Bard may not pass it on.
 */
import { get, writable, type Readable } from 'svelte/store';
import { base64ToBytes, bytesToBase64 } from '../core/library/covers';
import { LARGEST_FONT, readFont, type FontFacts } from '../core/reading/fontFile';
import type { AppDataStore } from '../core/sync/syncEngine';
import type { KeyValueStore } from '../platform/types';
import { BOOKERLY, type OwnFace, type OwnFamily } from '../ui/reader/fonts';

export interface OwnFonts {
  families: Readable<OwnFamily[]>;
  /** What is on this device, then what Drive has. Never rejects. */
  load(): Promise<void>;
  add(files: File[]): Promise<{ added: OwnFamily[]; refused: Array<{ name: string; why: string }> }>;
  /** Here and in Drive. */
  remove(familyId: string): Promise<void>;
  /** Whether the device has a font of this name itself. */
  isOnDevice(name: string): Promise<boolean>;
}

interface Kept extends FontFacts {
  id: string;
  /** Drive has it. */
  sent?: boolean;
}

export interface OwnFontsDeps {
  local: KeyValueStore;
  remote: AppDataStore;
  mayAsk(): boolean;
  /** Whether the browser can draw with it. */
  loads?(source: string): Promise<boolean>;
  urls?: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
}

const LIST = 'own-fonts';
const GONE = 'own-fonts-gone';
const fileKey = (id: string): string => `own-font/${id}`;
const REMOTE = 'fonts/';
const remoteName = (id: string): string => `${REMOTE}${id}.json`;
const MOST = 40;

const loadsFont = async (source: string): Promise<boolean> => {
  try {
    await new FontFace('Bard Trial', source).load();
    return true;
  } catch {
    return false;
  }
};

const isFacts = (v: unknown): v is FontFacts => {
  const f = v as FontFacts | null;
  return typeof f === 'object' && f !== null && typeof f.family === 'string' && f.family !== '' && Number.isFinite(f.weight) && typeof f.italic === 'boolean' && typeof f.variable === 'boolean';
};
export const familyId = (family: string): string => (/\bbookerly\b/i.test(family) ? BOOKERLY : `own-${family.toLowerCase()}`);

async function idOf(bytes: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return [...new Uint8Array(hash)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function createOwnFonts({ local, remote, mayAsk, loads = loadsFont, urls = URL }: OwnFontsDeps): OwnFonts {
  const families = writable<OwnFamily[]>([]);
  let kept: Kept[] = [];
  /** Removed here, and not yet in Drive. */
  let gone: string[] = [];
  const faces = new Map<string, OwnFace>();
  let isRead = false;

  /** One change after another. */
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job);
    queue = run.catch(() => {});
    return run;
  };

  async function show(): Promise<void> {
    for (const [id, face] of faces) {
      if (kept.some((k) => k.id === id)) continue;
      urls.revokeObjectURL(face.url);
      faces.delete(id);
    }
    for (const { id, weight, italic, variable } of kept) {
      if (faces.has(id)) continue;
      const file = await local.get<Blob>(fileKey(id)).catch(() => undefined);
      if (file) faces.set(id, { url: urls.createObjectURL(file), weight, italic, variable });
    }
    const shown = new Map<string, OwnFamily>();
    for (const k of kept) {
      const face = faces.get(k.id);
      if (!face) continue;
      const id = familyId(k.family);
      const family = shown.get(id) ?? { id, name: id === BOOKERLY ? 'Bookerly' : k.family, faces: [] };
      family.faces.push(face);
      shown.set(id, family);
    }
    families.set([...shown.values()].sort((a, b) => a.name.localeCompare(b.name)));
  }

  async function read(): Promise<void> {
    if (isRead) return;
    const [list, removed] = await Promise.all([local.get<unknown>(LIST), local.get<unknown>(GONE)]);
    kept = Array.isArray(list) ? list.filter((k): k is Kept => isFacts(k) && typeof (k as Kept).id === 'string') : [];
    gone = Array.isArray(removed) ? removed.filter((id): id is string => typeof id === 'string') : [];
    isRead = true;
    await show();
  }

  /** Drive and this device alike: what each has and the other hasn't, unless it was removed. */
  async function meet(): Promise<void> {
    if (!mayAsk()) return;
    const there = new Set((await remote.list(REMOTE)).map(({ name }) => name.slice(REMOTE.length).replace(/\.json$/, '')));
    for (const id of [...gone]) {
      if (there.has(id)) await remote.del(remoteName(id));
      there.delete(id);
      gone = gone.filter((g) => g !== id);
      await local.set(GONE, gone);
    }
    for (const k of [...kept]) {
      if (there.has(k.id)) k.sent = true;
      else if (k.sent) {
        // Another device removed it.
        kept = kept.filter((o) => o !== k);
        await local.del(fileKey(k.id)).catch(() => {});
      } else {
        const file = await local.get<Blob>(fileKey(k.id));
        if (!file) continue;
        const { id: _, sent: __, ...facts } = k;
        await remote.put(remoteName(k.id), JSON.stringify({ ...facts, data: bytesToBase64(new Uint8Array(await file.arrayBuffer())) }));
        k.sent = true;
      }
      await local.set(LIST, kept);
    }
    for (const id of there) {
      if (kept.length >= MOST || kept.some((k) => k.id === id)) continue;
      const file = await remote.get(remoteName(id));
      if (!file) continue;
      try {
        const said = JSON.parse(file.text) as FontFacts & { data: string };
        if (!isFacts(said) || typeof said.data !== 'string') continue;
        const bytes = base64ToBytes(said.data);
        if (bytes.length > LARGEST_FONT) continue;
        await local.set(fileKey(id), new Blob([bytes]));
        kept.push({ id, family: said.family, weight: said.weight, italic: said.italic, variable: said.variable, sent: true });
      } catch {
        continue; // a damaged one doesn't keep the others away
      }
      await local.set(LIST, kept);
    }
    await show();
  }

  return {
    families: { subscribe: families.subscribe },
    load: () =>
      inTurn(async () => {
        await read();
        await meet();
      }).catch(() => {}),
    async add(files) {
      const result = await inTurn(async () => {
        await read();
        const ids = new Set<string>();
        const refused: Array<{ name: string; why: string }> = [];
        for (const file of files) {
          const refuse = (why: string): void => void refused.push({ name: file.name, why });
          if (file.size > LARGEST_FONT) {
            refuse('too large, 3.5 MB at most.');
            continue;
          }
          const bytes = new Uint8Array(await file.arrayBuffer());
          const facts = await readFont(bytes, file.name);
          if (!facts) {
            refuse("this isn't a font file.");
            continue;
          }
          const id = await idOf(bytes);
          ids.add(familyId(facts.family));
          if (kept.some((k) => k.id === id)) continue;
          if (kept.length >= MOST) {
            refuse(`there are ${MOST} files already.`);
            continue;
          }
          const blob = new Blob([bytes]);
          const url = urls.createObjectURL(blob);
          const canDraw = await loads(`url("${url}")`).finally(() => urls.revokeObjectURL(url));
          if (!canDraw) {
            refuse("this browser can't use it.");
            continue;
          }
          await local.set(fileKey(id), blob);
          kept.push({ id, ...facts });
          gone = gone.filter((g) => g !== id);
          await Promise.all([local.set(LIST, kept), local.set(GONE, gone)]);
        }
        await show();
        return { added: get(families).filter((f) => ids.has(f.id)), refused };
      });
      void inTurn(meet).catch(() => {}); // later, without a connection
      return result;
    },
    async remove(familyIdOf) {
      await inTurn(async () => {
        await read();
        const ids = kept.filter((k) => familyId(k.family) === familyIdOf).map((k) => k.id);
        gone = [...new Set([...gone, ...ids])];
        await local.set(GONE, gone);
        kept = kept.filter((k) => !ids.includes(k.id));
        await local.set(LIST, kept);
        for (const id of ids) await local.del(fileKey(id)).catch(() => {});
        await show();
      });
      void inTurn(meet).catch(() => {});
    },
    isOnDevice: (name) => loads(`local("${name.replace(/["\\]/g, '')}")`),
  };
}
