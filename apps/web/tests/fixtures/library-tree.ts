import type { DriveNode } from '../../src/core/types';

/**
 * Mirrors the owner's real library shapes (spec §8 examples).
 * Drive returns `size` as a string; `mimeType` is intentionally unreliable
 * (some .m4b files report `video/mp4`).
 */

/**
 * Parseable synthetic MP3 bytes for every fixture mp3 part, with the declared
 * size set to the true byte length so FakeDrive range reads are exact. The
 * header FF FB 90 00 is MPEG-1 Layer III, 128 kbps, 44.1 kHz, stereo, no CRC
 * (frame length 144*128000/44100 = 417 bytes, no padding). The media probe
 * then behaves like on a real file — first-frame header → CBR duration
 * estimate — instead of scanning a synthetic multi-hundred-megabyte zero file
 * block by block. Bodies are deterministic filler; nothing decodes audio.
 */
const MP3_FRAME_LEN = 417;
function makeMp3(frames: number): Uint8Array {
  const out = new Uint8Array(frames * MP3_FRAME_LEN);
  for (let f = 0; f < frames; f++) {
    const off = f * MP3_FRAME_LEN;
    out[off] = 0xff;
    out[off + 1] = 0xfb;
    out[off + 2] = 0x90;
    out[off + 3] = 0x00;
    for (let i = 4; i < MP3_FRAME_LEN; i++) out[off + i] = (i * 31 + f * 7) & 0xff;
  }
  return out;
}
const CBR_MP3 = makeMp3(8);
const MP3_SIZE = String(CBR_MP3.length);
export const ids = {
  root: 'f-root',
  dcc: 'f-dcc',
  stormlight: 'f-stormlight',
  wayOfKings: 'f-wok',
  mistborn: 'f-mistborn',
  finalEmpire: 'f-final-empire',
  era2: 'f-era2',
  alloy: 'f-alloy',
  /** The metadata.json sidecar file; its folder is 'f-alloy-sidecars'. */
  alloyMeta: 'f-alloy-meta',
  covers: 'f-covers',
  notes: 'f-notes',
} as const;

const FOLDER_MIME = 'application/vnd.google-apps.folder';

function folder(id: string, name: string, parentId: string | null, children: DriveNode[]): DriveNode {
  return { id, name, mimeType: FOLDER_MIME, isFolder: true, modifiedTime: '2026-01-01T00:00:00Z', parentId, children };
}

function file(id: string, name: string, mimeType: string, parentId: string, size = '1048576'): DriveNode {
  return { id, name, mimeType, isFolder: false, size, modifiedTime: '2026-01-01T00:00:00Z', parentId };
}

const covers = folder(ids.covers, 'covers', ids.dcc, [
  file('f-covers-s1', 'S1.jpg', 'image/jpeg', ids.covers),
  file('f-covers-s2', 'S2.jpg', 'image/jpeg', ids.covers),
  file('f-covers-s3', 'S3.jpg', 'image/jpeg', ids.covers),
]);

const dcc = folder(ids.dcc, 'Dungeon Crawler Carl', ids.root, [
  file('f-dcc-01', 'DCC 01 - Dungeon Crawler Carl.m4b', 'video/mp4', ids.dcc, '900000000'),
  file('f-dcc-02', 'DCC 02 - Ice Planet Clown.m4b', 'video/mp4', ids.dcc, '950000000'),
  file('f-dcc-03', 'DCC 03 - The Dungeon Anarchist.m4b', 'video/mp4', ids.dcc, '1000000000'),
  covers,
]);

const wayOfKings = folder(ids.wayOfKings, 'Way of Kings', ids.stormlight, [
  file('f-wok-file', 'The Way of Kings.m4b', 'video/mp4', ids.wayOfKings, '2200000000'),
]);
const stormlight = folder(ids.stormlight, 'Stormlight Archive', ids.root, [wayOfKings]);

// 21 MP3 parts: chapters 0101..0103, 7 parts each.
const finalEmpireParts: DriveNode[] = [];
for (const ch of ['0101', '0102', '0103']) {
  for (let p = 1; p <= 7; p++) {
    const name = `MISTBORN${ch}P${String(p).padStart(2, '0')}.mp3`;
    finalEmpireParts.push(file(`f-fe-${ch}-${p}`, name, 'audio/mpeg', ids.finalEmpire, MP3_SIZE));
  }
}
const finalEmpire = folder(ids.finalEmpire, 'Final Empire', ids.mistborn, finalEmpireParts);
const mistborn = folder(ids.mistborn, 'Mistborn', ids.root, [finalEmpire]);

// The sidecar folder id must not collide with the metadata.json file id
// ('f-alloy-meta'): FakeDrive keys files by id, so a duplicate would silently
// replace one node with the other (this exact bug hid metadata.json from the
// scanner — see docs/decisions.md).
const alloySidecarsDir = 'f-alloy-sidecars';
const alloyMeta = folder(alloySidecarsDir, 'Brandon Sanderson - The Alloy of Law [Mistborn # 4]', ids.alloy, [
  file('f-alloy-opf', 'metadata.opf', 'application/octet-stream', alloySidecarsDir),
]);
const alloy = folder(ids.alloy, 'The Alloy of Law (GraphicAudio)', ids.era2, [
  ...Array.from({ length: 7 }, (_, i) =>
    file(`f-alloy-p${i + 1}`, `MISTBORN04P${String(i + 1).padStart(2, '0')}.mp3`, 'audio/mpeg', ids.alloy, MP3_SIZE),
  ),
  file('f-alloy-cover', 'cover.jpg', 'image/jpeg', ids.alloy),
  file('f-alloy-meta', 'metadata.json', 'application/json', ids.alloy),
  alloyMeta,
]);
const era2 = folder(ids.era2, 'Mistborn Era 2', ids.root, [alloy]);

const notes = folder(ids.notes, 'Notes', ids.root, [file('f-notes-txt', 'readme.txt', 'text/plain', ids.notes)]);

export const ownerLibrary: DriveNode = folder(ids.root, 'Audiobooks', null, [
  file('f-tress', 'Tress of the Emerald Sea.m4b', 'video/mp4', ids.root, '800000000'),
  file('f-tww', 'Those Who Wait by Haley Cass.mp3', 'audio/mpeg', ids.root, MP3_SIZE),
  dcc,
  stormlight,
  mistborn,
  era2,
  notes,
]);

/**
 * Real bytes for every mp3 part in {@link ownerLibrary}, keyed by file id.
 * FakeDrive attaches these when seeding so media reads serve parseable audio
 * (and the declared sizes above match the content exactly).
 */
export const audioFixtureBytes: ReadonlyMap<string, Uint8Array> = (() => {
  const out = new Map<string, Uint8Array>();
  const walk = (node: DriveNode): void => {
    if (!node.isFolder && node.name.endsWith('.mp3')) out.set(node.id, CBR_MP3);
    for (const child of node.children ?? []) walk(child);
  };
  walk(ownerLibrary);
  return out;
})();

/**
 * Guard: every fixture id must be unique. FakeDrive keys its file map by id,
 * so a duplicate would silently replace one node with the other and every
 * symptom would appear far from its cause. Fail loudly at import instead.
 */
{
  const seen = new Set<string>();
  const walk = (node: DriveNode): void => {
    if (seen.has(node.id)) throw new Error(`fixture: duplicate id ${node.id} (${node.name})`);
    seen.add(node.id);
    for (const child of node.children ?? []) walk(child);
  };
  walk(ownerLibrary);
}