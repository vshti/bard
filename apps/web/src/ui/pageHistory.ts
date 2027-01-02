/**
 * The pages that were left for the present one, for the way back: how far each was scrolled, and what it was asked
 * for. A page is built anew when it is shown again, so it can't know that by itself.
 */
interface Left {
  hash: string;
  y: number;
  kept: Record<string, unknown>;
}

const MOST = 50;
let pages: Left[] = [{ hash: '#/', y: 0, kept: {} }];

let isReturn = false;
/** Whether the page that shows is one that was left for the last. */
export const isBack = (): boolean => isReturn;

/** The address names another page. `y`: how far the last one is scrolled. Returns how far to scroll the new one. */
export function turnPage(hash: string, y: number): number {
  isReturn = pages.at(-2)?.hash === hash;
  if (isReturn) {
    pages.pop();
    return pages.at(-1)!.y;
  }
  pages.at(-1)!.y = y;
  pages = [...pages, { hash, y: 0, kept: {} }].slice(-MOST);
  return 0;
}

/** What the page kept before it was left for another one; `first` when it is new. */
export function kept<T>(name: string, first: T): T {
  const { kept: all } = pages.at(-1)!;
  return name in all ? (all[name] as T) : first;
}
export function keep(name: string, value: unknown): void {
  pages.at(-1)!.kept[name] = value;
}
