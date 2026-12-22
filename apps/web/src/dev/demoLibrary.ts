/**
 * The demo library (plan 1.2 Task 1): eight books, each a folder holding one
 * real fixture audio file and a generated `cover.png`.
 *
 *   Audiobooks/
 *     The Lantern Road/          chapters.m4b   (book id = the m4b's file id)
 *     Salt and Starlight/        id3-chap.mp3
 *     The Quiet Engine/          vbr-xing.mp3
 *     The Ember Trilogy/         series of 3 (Book 1 - Kindling, 2 - Flame, 3 - Ash)
 *     Tales of the North/        series holding the nested series
 *       Winter Cycle/            (Book 1 - Frost, Book 2 - Thaw)
 *
 * A file book's id is the audio file's id (m4b rule 1); a folder book's id is
 * its folder's id (mp3 rule 3). `DEMO_IDS` names the books with known states.
 */
import type { DriveNode } from '../core/types';

export type DemoAudio = 'chapters.m4b' | 'id3-chap.mp3' | 'vbr-xing.mp3' | 'cbr-no-xing.mp3';
export const DEMO_AUDIO: DemoAudio[] = ['chapters.m4b', 'id3-chap.mp3', 'vbr-xing.mp3', 'cbr-no-xing.mp3'];

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const TIME = '2026-12-01T00:00:00Z';
export const DEMO_ROOT = 'demo-root';
export const DEMO_EMPTY_ROOT = 'demo-empty-root';

export const DEMO_IDS = {
  /** 40 % through (72 s of 180 s); the Continue hero. Conflict scenario prompts here. */
  partial: 'demo-lantern-m4b',
  finished: 'demo-salt',
  downloaded: 'demo-quiet',
  /** A progress record whose book is no longer in the library. */
  unavailable: 'demo-gone',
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
}

function folder(id: string, name: string, parentId: string | null, children: DriveNode[]): DriveNode {
  return { id, name, mimeType: FOLDER_MIME, isFolder: true, modifiedTime: TIME, parentId, children };
}

function file(id: string, name: string, mimeType: string, parentId: string, size: number): DriveNode {
  return { id, name, mimeType, isFolder: false, size: String(size), modifiedTime: TIME, parentId };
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
  return { tree, audioFor, coverHues };
}

/** A root folder with nothing playable in it (the `empty` scenario). */
export function emptyDemoTree(): DriveNode {
  return folder(DEMO_EMPTY_ROOT, 'Audiobooks', null, [
    file('demo-empty-notes', 'readme.txt', 'text/plain', DEMO_EMPTY_ROOT, 12),
  ]);
}
