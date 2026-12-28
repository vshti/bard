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
const goneName = (id: string): string => `${REMOTE}${id}.gone`;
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
export const familyId = (family: string): string => (/\bbookerly/i.test(family) ? BOOKERLY : `own-${family.toLowerCase()}`);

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

  /** Each time anew: another tab may have changed it. */
  async function read(): Promise<void> {
    const [list, removed] = await Promise.all([local.get<unknown>(LIST), local.get<unknown>(GONE)]);
    kept = Array.isArray(list) ? list.filter((k): k is Kept => isFacts(k) && typeof (k as Kept).id === 'string') : [];
    gone = Array.isArray(removed) ? removed.filter((id): id is string => typeof id === 'string') : [];
  }
  /** One change of what is kept, told at once. */
  const change = <T>(job: () => Promise<T>): Promise<T> =>
    inTurn(async () => {
      await read();
      return job().finally(show);
    });

  /** Read once more: while Drive was asked, another tab may have added one. */
  async function markSent(id: string): Promise<void> {
    await read();
    const k = kept.find((o) => o.id === id);
    if (k) k.sent = true;
    await local.set(LIST, kept);
  }
  async function send(k: Kept): Promise<void> {
    const file = await local.get<Blob>(fileKey(k.id));
    if (!file) return;
    const { id, sent: _, ...facts } = k;
    await remote.put(remoteName(id), JSON.stringify({ ...facts, data: bytesToBase64(new Uint8Array(await file.arrayBuffer())) }));
    await remote.del(goneName(id));
    await markSent(id);
  }
  async function fetchOne(id: string): Promise<void> {
    if (kept.length >= MOST || gone.includes(id) || kept.some((k) => k.id === id)) return;
    const file = await remote.get(remoteName(id));
    if (!file) return;
    const said = JSON.parse(file.text) as FontFacts & { data: string };
    if (!isFacts(said) || typeof said.data !== 'string') return;
    const bytes = base64ToBytes(said.data);
    if (bytes.length > LARGEST_FONT) return;
    await local.set(fileKey(id), new Blob([bytes]));
    await read();
    if (kept.some((k) => k.id === id)) return;
    kept.push({ id, family: said.family, weight: said.weight, italic: said.italic, variable: said.variable, sent: true });
    await local.set(LIST, kept);
  }

  /**
   * Drive and this device alike. One that was removed leaves a small file that says so: one that is only missing in
   * Drive, as in another account, is never removed here. What fails is left for the next time, and holds up no other.
   */
  async function meetOnce(): Promise<void> {
    if (!mayAsk()) return;
    const names = (await remote.list(REMOTE)).map(({ name }) => name.slice(REMOTE.length));
    const there = new Set(names.filter((n) => n.endsWith('.json')).map((n) => n.slice(0, -5)));
    const removed = new Set(names.filter((n) => n.endsWith('.gone')).map((n) => n.slice(0, -5)));
    await change(async () => {
      for (const id of gone) {
        try {
          await remote.put(goneName(id), '{}');
          if (there.has(id)) await remote.del(remoteName(id));
          gone = gone.filter((g) => g !== id);
          await local.set(GONE, gone);
        } catch {
          // later
        }
        there.delete(id);
      }
      for (const k of kept.filter((o) => o.sent && !there.has(o.id) && removed.has(o.id))) {
        kept = kept.filter((o) => o !== k);
        await local.set(LIST, kept);
        await local.del(fileKey(k.id)).catch(() => {});
      }
    });
    const ids = await inTurn(async () => kept.filter((k) => !k.sent || !there.has(k.id)).map((k) => k.id));
    for (const id of ids) {
      await change(async () => {
        const k = kept.find((o) => o.id === id);
        if (!k) return;
        if (!there.has(id)) await send(k);
        else {
          k.sent = true;
          await local.set(LIST, kept);
        }
      }).catch(() => {});
    }
    for (const id of there) await change(() => fetchOne(id)).catch(() => {});
  }
  let meeting: Promise<void> | null = null;
  let again = false;
  function meet(): Promise<void> {
    again = true;
    meeting ??= (async () => {
      while (again) {
        again = false;
        await meetOnce().catch(() => {}); // later, without a connection
      }
    })().finally(() => (meeting = null));
    return meeting;
  }

  return {
    families: { subscribe: families.subscribe },
    async load() {
      await change(async () => {}).catch(() => {});
      await meet();
    },
    async add(files) {
      const result = await change(async () => {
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
          if (kept.some((k) => k.id === id)) {
            ids.add(familyId(facts.family));
            continue;
          }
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
          try {
            await local.set(fileKey(id), blob);
            await local.set(GONE, gone.filter((g) => g !== id));
            await local.set(LIST, [...kept, { id, ...facts }]);
          } catch {
            await local.del(fileKey(id)).catch(() => {});
            refuse("there is no room for it on this device.");
            continue;
          }
          kept.push({ id, ...facts });
          gone = gone.filter((g) => g !== id);
          ids.add(familyId(facts.family));
        }
        return { ids, refused };
      });
      void meet();
      return { added: get(families).filter((f) => result.ids.has(f.id)), refused: result.refused };
    },
    async remove(familyIdOf) {
      await change(async () => {
        const ids = kept.filter((k) => familyId(k.family) === familyIdOf).map((k) => k.id);
        gone = [...new Set([...gone, ...ids])];
        await local.set(GONE, gone);
        kept = kept.filter((k) => !ids.includes(k.id));
        await local.set(LIST, kept);
        for (const id of ids) await local.del(fileKey(id)).catch(() => {});
      });
      void meet();
    },
    isOnDevice: (name) => loads(`local("${name.replace(/["\\]/g, '')}")`),
  };
}
