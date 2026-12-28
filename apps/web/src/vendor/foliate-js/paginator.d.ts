/** What Bard uses of foliate-js's page view (see README.md). */
import type { EPUB } from './epub';

export interface Relocated {
  reason: 'page' | 'snap' | 'scroll' | 'navigation' | 'anchor' | 'selection' | null;
  range: Range;
  index: number;
  fraction?: number;
  size?: number;
  /** The reader turned the page, also into another chapter. */
  turn: boolean;
}
type Anchor = number | Range | Element | null;
/** `foliate-paginator`. Events: `load` {doc, index}, `relocate` {@link Relocated}, `missing` {index, error}. */
export class Paginator extends HTMLElement {
  open(book: Pick<EPUB, 'sections' | 'dir'> & { transformTarget?: EventTarget }): void;
  goTo(target: { index: number; anchor?: Anchor | ((doc: Document) => Anchor) }): Promise<boolean | undefined>;
  next(distance?: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  setStyles(styles: [before: string, after: string]): void;
  getContents(): Array<{ index: number; doc: Document }>;
  focusView(): void;
  destroy(): void;
  /** Ends at once what still moves, and tells of it. */
  finish(): void;
  /** The next page is to the left. */
  readonly isRtl: boolean;
  readonly page: number;
  readonly pages: number;
  readonly scrolled: boolean;
  /** While scrolling, in pixels: how far, how high the window is, how long the chapter. */
  readonly start: number;
  readonly end: number;
  readonly size: number;
  readonly viewSize: number;
}
