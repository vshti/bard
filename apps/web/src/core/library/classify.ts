import {
  audioExt,
  extraKind,
  isEpubName,
  type AudioExt,
  type Book,
  type DriveNode,
  type Extra,
  type Library,
  type LibraryRoot,
  type Overrides,
  type Part,
  type Series,
} from '../types';
import { naturalCompare, seriesOrderKey } from './naturalSort';
import { idsIn, joinTrees } from './roots';

/**
 * Library classification: spec §8 rules 1–6, with the binding
 * "book folder vs series" clarifications from the plan (Task 2, step 4)
 * and Addendum A2.
 *
 * EPUBs are placed around the audio rules and never change what those decide.
 */

function titleFromFileName(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

function toPart(node: DriveNode): Part {
  const ext = audioExt(node.name);
  if (!ext) throw new Error(`not audio: ${node.name}`);
  return {
    fileId: node.id,
    name: node.name,
    ext,
    size: node.size ? Number(node.size) : 0,
    ...(node.size === undefined ? { sizeUnknown: true as const } : {}),
    // Task 9: carried through so the library index can key on content.
    md5: node.md5,
    modifiedTime: node.modifiedTime,
    ...(node.createdTime ? { createdTime: node.createdTime } : {}),
  };
}

function audioChildren(node: DriveNode): DriveNode[] {
  return (node.children ?? []).filter((c) => !c.isFolder && audioExt(c.name) !== null);
}

function hasAudioBelow(node: DriveNode, memo: Map<string, boolean>): boolean {
  const cached = memo.get(node.id);
  if (cached !== undefined) return cached;
  let result = audioChildren(node).length > 0;
  if (!result) {
    for (const c of node.children ?? []) {
      if (c.isFolder && hasAudioBelow(c, memo)) {
        result = true;
        break;
      }
    }
  }
  memo.set(node.id, result);
  return result;
}

/** Every audio file beneath `node`, with its path relative to `node` (e.g. `CD1/01.mp3`). */
function collectAudioBelow(node: DriveNode, prefix: string[] = []): Array<{ file: DriveNode; path: string[] }> {
  const out: Array<{ file: DriveNode; path: string[] }> = [];
  for (const c of node.children ?? []) {
    if (c.isFolder) out.push(...collectAudioBelow(c, [...prefix, c.name]));
    else if (audioExt(c.name) !== null) out.push({ file: c, path: [...prefix, c.name] });
  }
  return out;
}

/** Natural comparison segment by segment, so `CD2/…` sorts before `CD10/…`. */
function comparePaths(a: string[], b: string[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const c = naturalCompare(a[i]!, b[i]!);
    if (c !== 0) return c;
  }
  return a.length - b.length;
}

const isCover = (lowerName: string): boolean => ['cover.jpg', 'cover.png', 'folder.jpg'].includes(lowerName);

/** Whether a file of this name can be of use for a book. */
export function isBookFile(name: string): boolean {
  const lower = name.toLowerCase();
  return audioExt(name) !== null || isEpubName(name) || lower === 'metadata.json' || lower === 'metadata.opf' || isCover(lower);
}

/** Sidecars live in the book's folder and in direct child folders that contain no audio. */
function findSidecars(folderNode: DriveNode, audioLessChildren: DriveNode[]): Book['sidecars'] {
  const sidecars: Book['sidecars'] = {};
  for (const f of [folderNode, ...audioLessChildren]) {
    for (const c of f.children ?? []) {
      const lower = c.name.toLowerCase();
      if (lower === 'metadata.json' && sidecars.metadataJson === undefined) sidecars.metadataJson = c.id;
      else if (lower === 'metadata.opf' && sidecars.opf === undefined) sidecars.opf = c.id;
      else if (isCover(lower) && sidecars.cover === undefined) sidecars.cover = c.id;
    }
  }
  return sidecars;
}

/** Other names for the cover, which the player shows already. */
const COVERS = /^(cover|folder|front|albumart)(?!\p{L})/iu;
const plain = (name: string): string => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Plan 6.4: the pictures and PDFs right in these folders, but for covers. A picture with the book's own name is one. */
function extrasIn(folders: DriveNode[], titles: string[]): Extra[] {
  const own = new Set(titles.map(plain));
  return folders.flatMap((f) => f.children ?? []).flatMap((c): Extra[] => {
    const kind = c.isFolder ? null : extraKind(c);
    if (!kind || (kind === 'picture' && (COVERS.test(c.name) || own.has(plain(titleFromFileName(c.name)))))) return [];
    return [{ fileId: c.id, name: titleFromFileName(c.name), kind, size: c.size ? Number(c.size) : null, version: c.md5 ?? c.modifiedTime }];
  }).sort((a, b) => naturalCompare(a.name, b.name));
}

function giveExtras(book: Book, extras: Extra[]): void {
  if (extras.length > 0) book.extras = extras;
}

/** Several books in one folder: a file that is named after some of them is theirs, any other is everybody's. */
function shareExtras(folder: DriveNode, books: Book[]): void {
  const extras = extrasIn([folder], books.map((b) => b.title));
  if (extras.length === 0) return;
  /** By the longest title that fits: "Dune Messiah map" is not Dune's. */
  const named = (e: Extra): Book[] => {
    const fit = books.filter((b) => plain(b.title) !== '' && ` ${plain(e.name)} `.startsWith(` ${plain(b.title)} `));
    const longest = Math.max(...fit.map((b) => plain(b.title).length));
    return fit.filter((b) => plain(b.title).length === longest);
  };
  for (const b of books) giveExtras(b, extras.filter((e) => named(e).length === 0 || named(e).includes(b)));
}

function audioLessChildFolders(node: DriveNode, memo: Map<string, boolean>): DriveNode[] {
  return (node.children ?? []).filter((c) => c.isFolder && !hasAudioBelow(c, memo));
}

function makeFileBook(node: DriveNode, sidecars: Book['sidecars']): Book {
  const title = titleFromFileName(node.name);
  return {
    id: node.id,
    kind: 'file',
    title,
    parts: [toPart(node)],
    seriesId: null,
    seriesIndex: seriesOrderKey(title),
    sidecars,
  };
}

function makeFolderBook(
  folderNode: DriveNode,
  audio: DriveNode[],
  sidecars: Book['sidecars'],
  sortByName = true,
): Book {
  const parts = audio.map(toPart);
  if (sortByName) parts.sort((a, b) => naturalCompare(a.name, b.name));
  return {
    id: folderNode.id,
    kind: 'folder',
    title: folderNode.name,
    parts,
    seriesId: null,
    seriesIndex: seriesOrderKey(titleFromFileName(folderNode.name)),
    sidecars,
  };
}

function epubChildren(node: DriveNode): DriveNode[] {
  return (node.children ?? []).filter((c) => !c.isFolder && isEpubName(c.name));
}

function makeEbook(node: DriveNode, sidecars: Book['sidecars']): Book {
  const title = titleFromFileName(node.name);
  return {
    id: node.id,
    kind: 'file',
    title,
    parts: [],
    epub: {
      fileId: node.id,
      name: node.name,
      size: node.size ? Number(node.size) : 0,
      md5: node.md5,
      modifiedTime: node.modifiedTime,
      ...(node.createdTime ? { createdTime: node.createdTime } : {}),
    },
    seriesId: null,
    seriesIndex: seriesOrderKey(title),
    sidecars,
  };
}

interface FolderOutcome {
  kind: 'empty' | 'book' | 'series';
  book?: Book;
  series?: Series;
  /** Ebooks that go wherever this folder's audiobook goes: into the parent's series, or to the top. */
  ebooks?: Book[];
}

function byTitleAndIndex<T extends { title: string }>(entries: T[], index: (e: T) => number | null): T[] {
  return [...entries].sort((a, b) => {
    const ai = index(a) ?? Number.POSITIVE_INFINITY;
    const bi = index(b) ?? Number.POSITIVE_INFINITY;
    if (ai !== bi) return ai - bi;
    return naturalCompare(a.title, b.title);
  });
}

/** A series' own books: by number (unnumbered last), then natural title. */
export function sortBooks(entries: Book[]): Book[] {
  return byTitleAndIndex(entries, (b) => b.seriesIndex);
}

/** Series carry no seriesIndex; derive one from the title, same rule as books. */
export function sortSeries(entries: Series[]): Series[] {
  return byTitleAndIndex(entries, (s) => seriesOrderKey(titleFromFileName(s.title)));
}

/** The top level: books and series together, by the same rule. */
export function sortTop(top: Library['top'], books: Library['books'], series: Library['series']): Library['top'] {
  const items = top.map((entry) => {
    const item = entry.type === 'book' ? books[entry.id] : series[entry.id];
    const index = 'parts' in item ? item.seriesIndex : seriesOrderKey(titleFromFileName(item.title));
    return { entry, title: item.title, index };
  });
  return byTitleAndIndex(items, (x) => x.index).map((x) => x.entry);
}

interface Ctx {
  overrides: Overrides;
  books: Record<string, Book>;
  series: Record<string, Series>;
  memo: Map<string, boolean>;
}

function addEbooks(files: DriveNode[], ctx: Ctx): Book[] {
  return files.map((f) => {
    const b = makeEbook(f, {});
    ctx.books[b.id] = b;
    return b;
  });
}

/** Every EPUB in and beneath an audiobook's folder; none of them gets its sidecars. */
function ebooksWithAudiobook(node: DriveNode, ctx: Ctx): Book[] {
  return [
    ...addEbooks(epubChildren(node), ctx),
    ...(node.children ?? []).filter((c) => c.isFolder).flatMap((c) => ebooksWithAudiobook(c, ctx)),
  ];
}

function makeSeries(node: DriveNode, books: Book[], childSeries: Series[], ctx: Ctx): Series {
  const contents = sortBooks(books);
  const s: Series = {
    id: node.id,
    title: node.name,
    parentSeriesId: null,
    bookIds: contents.map((b) => b.id),
    childSeriesIds: sortSeries(childSeries).map((x) => x.id),
  };
  for (const b of contents) b.seriesId = s.id;
  for (const x of childSeries) x.parentSeriesId = s.id;
  ctx.series[s.id] = s;
  return s;
}

/** A folder with no audio book or series: the same rules, with its EPUBs as the books. */
function classifyEbookFolder(node: DriveNode, ctx: Ctx): FolderOutcome {
  const folders = (node.children ?? []).filter((c) => c.isFolder);
  const outcomes = folders.map((c) => classifyEbookFolder(c, ctx));
  const direct = addEbooks(epubChildren(node), ctx);
  const subBooks = outcomes.flatMap((o) => (o.book ? [o.book] : []));
  const subSeries = outcomes.flatMap((o) => (o.series ? [o.series] : []));
  if (direct.length === 0 && subBooks.length === 0 && subSeries.length === 0) return { kind: 'empty' };
  if (direct.length === 1 && subBooks.length === 0 && subSeries.length === 0) {
    direct[0]!.sidecars = findSidecars(node, folders);
    return { kind: 'book', book: direct[0] };
  }
  return { kind: 'series', series: makeSeries(node, [...direct, ...subBooks], subSeries, ctx) };
}

/** A folder's outcome: by its audio, or where there is none, by its EPUBs. */
function classifyChild(node: DriveNode, ctx: Ctx): FolderOutcome {
  const outcome = classifyFolder(node, ctx);
  return outcome.kind === 'empty' ? classifyEbookFolder(node, ctx) : outcome;
}

function classifyFolder(node: DriveNode, ctx: Ctx): FolderOutcome {
  const { overrides } = ctx;
  const audioLess = audioLessChildFolders(node, ctx.memo);

  // Merge override (A2 / §8 rule 6): the folder is one book of all audio
  // beneath it. Checked before the children are classified (finding #18),
  // so no child books or series are registered; parts follow the relative
  // path, naturally sorted per segment (CD1/01, CD1/02, CD2/01, …).
  if (overrides.merge.includes(node.id)) {
    const below = collectAudioBelow(node).sort((a, b) => comparePaths(a.path, b.path));
    const book = makeFolderBook(node, below.map((x) => x.file), findSidecars(node, audioLess), false);
    giveExtras(book, extrasIn([node, ...audioLess], [book.title]));
    ctx.books[book.id] = book;
    return { kind: 'book', book, ebooks: ebooksWithAudiobook(node, ctx) };
  }

  const folders = (node.children ?? []).filter((c) => c.isFolder);
  const childOutcomes = folders.map((c) => classifyFolder(c, ctx));
  // Children without audio are read for EPUBs only when this folder turns out to be a series.
  const seriesOf = (books: Book[], childSeries: Series[]): FolderOutcome => {
    const ebookOutcomes = folders.filter((_, i) => childOutcomes[i]!.kind === 'empty').map((c) => classifyEbookFolder(c, ctx));
    const all = [
      ...books,
      ...addEbooks(epubChildren(node), ctx),
      ...childOutcomes.flatMap((o) => o.ebooks ?? []),
      ...ebookOutcomes.flatMap((o) => (o.book ? [o.book] : [])),
    ];
    const allSeries = [...childSeries, ...ebookOutcomes.flatMap((o) => (o.series ? [o.series] : []))];
    return { kind: 'series', series: makeSeries(node, all, allSeries, ctx) };
  };

  // Split override (A2): each direct audio file becomes its own book; the
  // folder becomes a series titled after the folder.
  if (overrides.split.includes(node.id)) {
    const direct = audioChildren(node)
      .slice()
      .sort((a, b) => naturalCompare(a.name, b.name))
      .map((f) => {
        const b = makeFileBook(f, {}); // m15: a split book isn't the folder's book
        ctx.books[b.id] = b;
        return b;
      });
    shareExtras(node, direct);
    const contents: Book[] = [...direct];
    const childSeries: Series[] = [];
    for (const outcome of childOutcomes) {
      if (outcome.kind === 'book' && outcome.book) contents.push(outcome.book);
      else if (outcome.kind === 'series' && outcome.series) childSeries.push(outcome.series);
    }
    return seriesOf(contents, childSeries);
  }

  // §8 rules 1–5.
  const direct = audioChildren(node);
  const directBooks: Book[] = [];
  const mp3Like = direct.filter((f) => audioExt(f.name) !== 'm4b' && audioExt(f.name) !== 'm4a');
  for (const f of direct) {
    const ext = audioExt(f.name) as AudioExt;
    if (ext === 'm4b' || ext === 'm4a') {
      // Rule 1: every m4b/m4a file is its own book, wherever it is.
      // Plan 1.2 Task 5 (m15): no folder sidecars yet; only a book folder gets them.
      const b = makeFileBook(f, {});
      ctx.books[b.id] = b;
      directBooks.push(b);
    }
  }
  if (mp3Like.length > 0) {
    // Rule 3 (and the plan's mixed-folder note): direct non-m4b/m4a audio
    // forms one book named after the folder.
    const b = makeFolderBook(node, mp3Like, {});
    ctx.books[b.id] = b;
    directBooks.push(b);
  }

  const subBooks: Book[] = [];
  const subSeries: Series[] = [];
  for (const outcome of childOutcomes) {
    if (outcome.kind === 'book' && outcome.book) subBooks.push(outcome.book);
    else if (outcome.kind === 'series' && outcome.series) subSeries.push(outcome.series);
  }

  if (directBooks.length === 0 && subBooks.length === 0 && subSeries.length === 0) {
    return { kind: 'empty' }; // Rule 5: no audio anywhere beneath → ignored.
  }

  // Binding book-folder rule: a non-root folder whose direct content is
  // exactly one book's audio, with no audio-bearing subfolders, is a book
  // folder (not a series). It supplies that book's sidecars and cover.
  if (directBooks.length === 1 && subBooks.length === 0 && subSeries.length === 0) {
    directBooks[0]!.sidecars = findSidecars(node, audioLess);
    giveExtras(directBooks[0]!, extrasIn([node, ...audioLess], [directBooks[0]!.title, node.name]));
    return { kind: 'book', book: directBooks[0], ebooks: ebooksWithAudiobook(node, ctx) };
  }

  shareExtras(node, directBooks);
  // Series: two or more books, or books coming from subfolders (even one).
  return seriesOf([...directBooks, ...subBooks], subSeries);
}

/** Build the library from a Drive tree with the given split/merge overrides. */
export function buildLibrary(root: DriveNode, overrides: Overrides): Library {
  const ctx: Ctx = { overrides, books: {}, series: {}, memo: new Map() };
  const audioLess = audioLessChildFolders(root, ctx.memo);

  // Loose audio files directly in the root are each their own book (§8 rule 2).
  const top: Library['top'] = [];
  const loose = audioChildren(root).map((f) => makeFileBook(f, findSidecars(root, audioLess)));
  shareExtras(root, loose);
  for (const b of loose) {
    ctx.books[b.id] = b;
    top.push({ type: 'book', id: b.id });
  }
  for (const b of addEbooks(epubChildren(root), ctx)) top.push({ type: 'book', id: b.id });
  for (const c of root.children ?? []) {
    if (!c.isFolder) continue;
    const outcome = classifyChild(c, ctx);
    if (outcome.kind === 'book' && outcome.book) {
      // A book folder directly under the root contributes its book to the top level.
      outcome.book.seriesId = null;
      top.push({ type: 'book', id: outcome.book.id });
    } else if (outcome.kind === 'series' && outcome.series) {
      top.push({ type: 'series', id: outcome.series.id });
    }
    for (const b of outcome.ebooks ?? []) top.push({ type: 'book', id: b.id });
  }

  return { rootId: root.id, rootName: root.name, books: ctx.books, series: ctx.series, top: sortTop(top, ctx.books, ctx.series) };
}

function locationOf(root: DriveNode): LibraryRoot['location'] {
  if (root.ownedByMe === false) return 'Shared with me';
  if (root.parentId) return 'My Drive';
  // Only My Drive itself and what others share have no parent. Its name is in
  // the account's language; its id ends in "ROOT", as Base64.
  return root.name === 'My Drive' || root.id.endsWith('Uk9PVA') ? null : 'Shared with me';
}

/** Plan 4.1 Task 2: the library of several folders. `buildLibrary` per folder, and one top level. `old`: see `joinTrees`. */
export function buildLibraryOf(trees: DriveNode[], overrides: Overrides, old: string[] = []): Library {
  const joined = joinTrees(trees, old);
  const libraries = joined.map((tree) => buildLibrary(tree, overrides));
  const books: Library['books'] = Object.assign({}, ...libraries.map((l) => l.books));
  const series: Library['series'] = Object.assign({}, ...libraries.map((l) => l.series));
  const idsOf = new Map(trees.map((tree) => [tree.id, idsIn(tree)]));
  const roots = trees.map((tree): LibraryRoot => {
    const ids = idsOf.get(tree.id)!;
    // `joinTrees` left it out because of one that it kept.
    const outer = joined.some((j) => j.id === tree.id) ? undefined : joined.find((j) => idsOf.get(j.id)!.has(tree.id));
    return {
      id: tree.id,
      name: tree.name,
      location: locationOf(tree),
      bookIds: Object.keys(books).filter((id) => ids.has(id)),
      ...(outer ? { inside: outer.id } : {}),
    };
  });
  const top = sortTop(libraries.flatMap((l) => l.top), books, series);
  return { rootId: trees[0]?.id ?? '', rootName: trees[0]?.name, books, series, top, roots };
}
