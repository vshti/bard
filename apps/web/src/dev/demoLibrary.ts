/**
 * The demo library (plan 1.2 Task 1): eight audiobooks, each a folder holding
 * one real fixture audio file and a generated `cover.png`, and three ebooks.
 *
 *   Audiobooks/
 *     The Lantern Road/          chapters.m4b   (book id = the m4b's file id)
 *     Salt and Starlight/        id3-chap.mp3
 *     The Quiet Engine/          vbr-xing.mp3
 *     The Ember Trilogy/         series of 3 (Book 1 - Kindling, 2 - Flame, 3 - Ash)
 *     Tales of the North/        series holding the nested series
 *       Winter Cycle/            (Book 1 - Frost, Book 2 - Thaw)
 *   Ebooks/                      a second library folder: three EPUBs with tall covers of their own (`buildDemoEbooks`)
 *
 * and folders that are not chosen (`addDemoFolders`): Radio plays and Photos in My Drive, Book club shared by someone else.
 *
 * A file book's id is the audio file's id (m4b rule 1); a folder book's id is
 * its folder's id (mp3 rule 3). `DEMO_IDS` names the books with known states.
 */
import { makePdf } from './makePdf';
import type { DriveNode } from '../core/types';
import type { FakeDrive } from './fakeDrive';
import { HARBOUR_LIGHTS, PAPER_COMPASS, TIDEWATER } from './demoBooks';
import { makeEpub, type EpubOptions } from './makeEpub';

export type DemoAudio = 'chapters.m4b' | 'id3-chap.mp3' | 'vbr-xing.mp3' | 'cbr-no-xing.mp3';
export const DEMO_AUDIO: DemoAudio[] = ['chapters.m4b', 'id3-chap.mp3', 'vbr-xing.mp3', 'cbr-no-xing.mp3'];

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const TIME = '2026-12-01T00:00:00Z';
export const DEMO_ROOT = 'demo-root';
export const DEMO_EBOOKS_ROOT = 'demo-ebooks';
export const DEMO_EMPTY_ROOT = 'demo-empty-root';

export const DEMO_IDS = {
  /** 40 % through (72 s of 180 s); the Continue hero. Conflict scenario prompts here. */
  partial: 'demo-lantern-m4b',
  finished: 'demo-salt',
  downloaded: 'demo-quiet',
  /** A progress record whose book is no longer in the library. */
  unavailable: 'demo-gone',
  /** Only in the `chapters` scenario: 12 chapters, badly named. */
  chapters: 'demo-ribbonwood',
  /** Ebooks: a plain one, one with narration, and one that is protected. */
  ebook: 'demo-paper-compass',
  narrated: 'demo-tidewater',
  locked: 'demo-glass-orchard',
} as const;

interface DemoBookSpec {
  folderId: string;
  name: string;
  audio: DemoAudio;
  /** Cover hue, 0–360. */
  hue: number;
}

export interface DemoTree {
  tree: DriveNode;
  /** fileId → which static demo audio file plays it. */
  audioFor: Map<string, DemoAudio>;
  /** cover fileId → hue to render. */
  coverHues: Map<string, number>;
  /** Files that are there as they are, by their id. */
  others: Map<string, Uint8Array>;
}

function folder(id: string, name: string, parentId: string | null, children: DriveNode[]): DriveNode {
  return { id, name, mimeType: FOLDER_MIME, isFolder: true, modifiedTime: TIME, parentId, children };
}

/** What came to Drive after the rest. */
const CAME: Record<string, string> = { 'demo-frost-audio': '2026-12-20T00:00:00Z', [DEMO_IDS.narrated]: '2026-12-18T00:00:00Z' };

function file(id: string, name: string, mimeType: string, parentId: string, size: number): DriveNode {
  return { id, name, mimeType, isFolder: false, size: String(size), modifiedTime: TIME, createdTime: CAME[id] ?? TIME, parentId };
}

const MIME: Record<DemoAudio, string> = {
  'chapters.m4b': 'audio/mp4',
  'id3-chap.mp3': 'audio/mpeg',
  'vbr-xing.mp3': 'audio/mpeg',
  'cbr-no-xing.mp3': 'audio/mpeg',
};

/** Builds the demo tree; `sizes` are the real byte lengths of the audio and cover files. */
export function buildDemoTree(audioSizes: Record<DemoAudio, number>, coverSize: (hue: number) => number): DemoTree {
  const audioFor = new Map<string, DemoAudio>();
  const coverHues = new Map<string, number>();

  const bookFolder = (spec: DemoBookSpec, parentId: string, audioId?: string): DriveNode => {
    const ext = spec.audio.slice(spec.audio.lastIndexOf('.'));
    const audioFileId = audioId ?? `${spec.folderId}-audio`;
    const coverId = `${spec.folderId}-cover`;
    audioFor.set(audioFileId, spec.audio);
    coverHues.set(coverId, spec.hue);
    return folder(spec.folderId, spec.name, parentId, [
      file(audioFileId, `${spec.name}${ext}`, MIME[spec.audio], spec.folderId, audioSizes[spec.audio]),
      file(coverId, 'cover.png', 'image/png', spec.folderId, coverSize(spec.hue)),
    ]);
  };

  const ember = 'demo-ember';
  const north = 'demo-north';
  const winter = 'demo-winter';
  const tree = folder(DEMO_ROOT, 'Audiobooks', null, [
    bookFolder({ folderId: 'demo-lantern', name: 'The Lantern Road', audio: 'chapters.m4b', hue: 28 }, DEMO_ROOT, DEMO_IDS.partial),
    bookFolder({ folderId: DEMO_IDS.finished, name: 'Salt and Starlight', audio: 'id3-chap.mp3', hue: 200 }, DEMO_ROOT),
    bookFolder({ folderId: DEMO_IDS.downloaded, name: 'The Quiet Engine', audio: 'vbr-xing.mp3', hue: 130 }, DEMO_ROOT),
    folder(ember, 'The Ember Trilogy', DEMO_ROOT, [
      bookFolder({ folderId: 'demo-ember-1', name: 'Book 1 - Kindling', audio: 'cbr-no-xing.mp3', hue: 8 }, ember),
      bookFolder({ folderId: 'demo-ember-2', name: 'Book 2 - Flame', audio: 'id3-chap.mp3', hue: 18 }, ember),
      bookFolder({ folderId: 'demo-ember-3', name: 'Book 3 - Ash', audio: 'vbr-xing.mp3', hue: 340 }, ember),
    ]),
    folder(north, 'Tales of the North', DEMO_ROOT, [
      folder(winter, 'Winter Cycle', north, [
        bookFolder({ folderId: 'demo-frost', name: 'Book 1 - Frost', audio: 'cbr-no-xing.mp3', hue: 220 }, winter),
        bookFolder({ folderId: 'demo-thaw', name: 'Book 2 - Thaw', audio: 'id3-chap.mp3', hue: 260 }, winter),
      ]),
    ]),
  ]);
  // Plan 6.4: a map and a booklet beside one of the books.
  const engine = tree.children!.find((c) => c.id === DEMO_IDS.downloaded)!;
  coverHues.set('demo-map', 90);
  const booklet = makePdf(['The Quiet Engine', 'The lower halls']);
  engine.children!.push(
    file('demo-map', 'Map of the Works.png', 'image/png', engine.id, coverSize(90)),
    file('demo-booklet', 'Booklet.pdf', 'application/pdf', engine.id, booklet.length),
  );
  return { tree, audioFor, coverHues, others: new Map([['demo-booklet', booklet]]) };
}

/** The ebooks of the `sequel` scenario, in their order. */
export const DEMO_SERIES = ['demo-harbour-1', 'demo-harbour-2', 'demo-harbour-3'];

/** In the `paired` scenario. */
export const DEMO_LANTERN_EBOOK = 'demo-lantern-ebook';

/** The folder with the three ebooks, and with `series` a series of three more; puts their files into `bytes`. */
export async function buildDemoEbooks(
  bytes: Map<string, Uint8Array>,
  makeCover: (hue: number, shape: 'tall') => Promise<Uint8Array>,
  series = false,
  /** The text of the first audiobook, as an ebook beside it. */
  lantern?: Pick<EpubOptions, 'chapters'>,
): Promise<DriveNode> {
  const add = async (id: string, hue: number, epub: EpubOptions): Promise<DriveNode> => {
    const data = await makeEpub({ ...epub, cover: { mime: 'image/png', bytes: await makeCover(hue, 'tall') } });
    bytes.set(id, data);
    return file(id, `${epub.title}.epub`, 'application/epub+zip', DEMO_EBOOKS_ROOT, data.length);
  };
  const books: DriveNode[] = [];
  for (const [i, title] of (series ? ['Harbour Lights', 'The Night Boats', 'A Lamp for Winter'] : []).entries()) {
    const node = await add(DEMO_SERIES[i]!, 20 + i * 110, { title, author: 'Ines Calder', ...HARBOUR_LIGHTS });
    books.push({ ...node, name: `Book ${i + 1} - ${title}.epub`, parentId: 'demo-harbour' });
  }
  return folder(DEMO_EBOOKS_ROOT, 'Ebooks', null, [
    await add(DEMO_IDS.ebook, 300, { title: 'The Paper Compass', author: 'Ida Marlow', ...PAPER_COMPASS }),
    await add(DEMO_IDS.narrated, 175, { title: 'Tidewater', author: 'Jonas Reed', narrationMs: (8 * 60 + 10) * 60_000, ...TIDEWATER() }),
    await add(DEMO_IDS.locked, 50, { title: 'The Glass Orchard', author: 'Mira Holt', drm: true }),
    ...(lantern ? [await add(DEMO_LANTERN_EBOOK, 28, { title: 'The Lantern Road', author: 'Edda Vane', ...lantern })] : []),
    ...(series ? [folder('demo-harbour', 'The Harbour Books', DEMO_EBOOKS_ROOT, books)] : []),
  ]);
}

/** A small StarDict dictionary, for Settings › Dictionary. In a folder below another, as Bard finds it by its name. */
function addDemoDictionary(drive: FakeDrive, parent: string): void {
  const words = [
    ['bell', 'A hollow piece of metal that sounds when it is struck.'],
    ['ferry', 'A boat that carries people and goods across water, to and fro.'],
    ['harbour', 'A place where ships lie safe from the sea.'],
  ] as const;
  const utf = new TextEncoder();
  const index: number[] = [];
  let at = 0;
  for (const [word, text] of words) {
    const size = utf.encode(text).length;
    index.push(...utf.encode(word), 0, ...[at, size].flatMap((n) => [n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255]));
    at += size;
  }
  const own = drive.addFolder(drive.addFolder(parent, 'Dictionaries').id, 'Harbour words').id;
  const add = (end: string, bytes: Uint8Array): void => void drive.addFile(own, { name: `harbour.${end}`, mimeType: 'application/octet-stream', bytes });
  add('ifo', utf.encode(`StarDict's dict ifo file\nversion=2.4.2\nbookname=Harbour words\nwordcount=${words.length}\nsametypesequence=m\n`));
  add('idx', new Uint8Array(index));
  add('dict', utf.encode(words.map(([, text]) => text).join('')));
}

/** Folders to add on Settings › Library folders. */
export async function addDemoFolders(drive: FakeDrive, audio: Uint8Array): Promise<void> {
  const plays = drive.addFolder('root', 'Radio plays', 'demo-plays').id;
  for (const name of ['The Night Ferry', 'Signal Hill']) {
    drive.addFile(drive.addFolder(plays, name).id, { name: `${name}.mp3`, mimeType: 'audio/mpeg', bytes: audio });
  }
  const photos = drive.addFolder('root', 'Photos', 'demo-photos').id;
  addDemoDictionary(drive, photos);
  const club = drive.addFolder('root', 'Book club', 'demo-club');
  Object.assign(club, { parents: [], sharedWithMe: true });
  const bytes = await makeEpub({ title: 'Harbour Lights', author: 'Ines Calder', ...HARBOUR_LIGHTS });
  drive.addFile(club.id, { name: 'Harbour Lights.epub', mimeType: 'application/epub+zip', bytes });
}

/**
 * The `chapters` scenario's extra book, as in docs/mockups/edit-book.html:
 * the mp3 with its ID3 tag replaced by one with 12 chapters, 15 s apart.
 */
export function chapterBook(mp3: Uint8Array, coverSize: number): { node: DriveNode; audioId: string; coverId: string; bytes: Uint8Array } {
  const names = ['Prologue', ...Array.from({ length: 10 }, (_, i) => `Part ${i + 1} - rbw`), 'Epilogue'];
  const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
  const frame = (id: string, body: number[]): number[] => [...ascii(id), ...u32(body.length), 0, 0, ...body];
  const frames = names.flatMap((name, i) =>
    frame('CHAP', [
      ...ascii(`c${i}`), 0,
      ...u32(i * 15_000), ...u32((i + 1) * 15_000),
      ...u32(0xffffffff), ...u32(0xffffffff),
      ...frame('TIT2', [0, ...ascii(name)]),
    ]),
  );
  const n = frames.length;
  const tag = [...ascii('ID3'), 3, 0, 0, (n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127, ...frames];
  const [a, b, c, d] = mp3.subarray(6, 10);
  const sound = mp3.subarray(10 + ((a! << 21) | (b! << 14) | (c! << 7) | d!));
  const bytes = new Uint8Array(tag.length + sound.length);
  bytes.set(tag);
  bytes.set(sound, tag.length);

  const id = DEMO_IDS.chapters;
  const [audioId, coverId] = [`${id}-audio`, `${id}-cover`];
  const node = folder(id, 'Ribbonwood', DEMO_ROOT, [
    file(audioId, 'ribbonwood_unabridged_64k.mp3', 'audio/mpeg', id, bytes.length),
    file(coverId, 'cover.png', 'image/png', id, coverSize),
  ]);
  return { node, audioId, coverId, bytes };
}

/** The `checkup` scenario's books: one without a cover, one that is there already, and one whose file is no sound. */
export function checkupBooks(mp3: Uint8Array): Array<{ node: DriveNode; audioId: string; bytes: Uint8Array }> {
  return [
    ['Lost Harbour', mp3],
    ['Salt and Starlight', mp3],
    ['The Night Train', new Uint8Array(40_000)],
  ].map(([name, bytes], i) => {
    const id = `demo-checkup-${i + 1}`;
    const sound = bytes as Uint8Array;
    return { audioId: `${id}-audio`, bytes: sound, node: folder(id, name as string, DEMO_ROOT, [file(`${id}-audio`, `${name as string}.mp3`, 'audio/mpeg', id, sound.length)]) };
  });
}

/** A root folder with nothing playable in it (the `empty` scenario). */
export function emptyDemoTree(): DriveNode {
  return folder(DEMO_EMPTY_ROOT, 'Audiobooks', null, [
    file('demo-empty-notes', 'readme.txt', 'text/plain', DEMO_EMPTY_ROOT, 12),
  ]);
}
