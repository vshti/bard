/** What Bard uses of foliate-js's EPUB (see README.md). */
export interface ManifestItem {
  href: string;
  id: string;
  mediaType: string;
  properties?: string[];
}
export interface Section {
  /** The chapter's path in the EPUB. */
  id: string;
  linear?: string | null;
  /** The timing file of its narration. */
  mediaOverlay?: ManifestItem | null;
  /** The address of the chapter's page, until `unload`. */
  load(): Promise<string | null>;
  unload(): void;
  resolveHref(href: string): string;
}
export interface TocEntry {
  label?: string;
  href?: string | null;
  subitems?: TocEntry[] | null;
}
export interface EpubSource {
  /**
   * With `type` it is for the page and must come back cleaned: a chapter
   * (`application/xhtml+xml`, whatever it is), a drawing or a style sheet.
   */
  loadText(path: string, type?: string): Promise<string | null>;
  loadBlob(path: string): Promise<Blob>;
  getSize(path: string): number;
}
export class EPUB {
  constructor(source: EpubSource);
  init(): Promise<this>;
  sections: Section[];
  toc?: TocEntry[] | null;
  dir?: string | null;
  metadata?: { language?: string | string[] };
  rendition?: { layout?: string };
  resources: { cover?: ManifestItem | null; manifest: ManifestItem[]; spine: Array<{ idref: string }> };
  transformTarget: EventTarget;
  resolveHref(href: string): { index: number; anchor(doc: Document): Element | Range | number | null } | null;
  destroy(): void;
}
