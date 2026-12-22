/**
 * Plan 1.6 Task 5: changes to many chapter names at once, as in
 * docs/mockups/edit-book.html. Pure: every function returns a new list.
 *
 * `selected` holds places in the list. `changed` counts the names a tool
 * worked on, `skipped` the selected ones it left alone.
 */

export type ToolResult = { names: string[]; changed: number; skipped: number } | { error: 'below-zero' };

export function selectRange(selected: ReadonlySet<number>, from: number, to: number): Set<number> {
  const all = new Set(selected);
  for (let i = Math.min(from, to); i <= Math.max(from, to); i++) all.add(i);
  return all;
}

// ------------------------------------------------------------------ numbers

/** `next`: the new number, given the old one and how many came before it. */
function renumber(names: string[], selected: ReadonlySet<number>, next: (n: bigint, nth: number) => bigint): ToolResult {
  const out = [...names];
  let changed = 0;
  let skipped = 0;
  for (const i of [...selected].sort((a, b) => a - b)) {
    const digits = /\d+/.exec(names[i]!)?.[0];
    if (digits === undefined) {
      skipped++;
      continue;
    }
    const n = next(BigInt(digits), changed++);
    if (n < 0n) return { error: 'below-zero' };
    const width = digits.startsWith('0') ? digits.length : 1;
    out[i] = names[i]!.replace(digits, String(n).padStart(width, '0'));
  }
  return { names: out, changed, skipped };
}

/** Adds `by` to the first number in each selected name. Leading zeros stay. */
export function shiftNumbers(names: string[], selected: ReadonlySet<number>, by: number): ToolResult {
  return renumber(names, selected, (n) => n + BigInt(by));
}

/** The selected names get `start`, `start` + 1 and so on, as their first number. */
export function numberFrom(names: string[], selected: ReadonlySet<number>, start: number): ToolResult {
  return renumber(names, selected, (_, nth) => BigInt(start + nth));
}

// ------------------------------------------------------------------ typing

/** `old.slice(at, oldEnd)` became `text`. */
interface Change {
  at: number;
  oldEnd: number;
  text: string;
}

const characters = 'Segmenter' in Intl ? new Intl.Segmenter() : null;

/** Whether `i` lies between two whole characters: not inside an emoji, nor before a combining accent. */
function isBoundary(s: string, i: number): boolean {
  if (i <= 0 || i >= s.length) return true;
  if (s.charCodeAt(i - 1) < 0x300 && s.charCodeAt(i) < 0x300) return true;
  if (characters) return characters.segment(s).containing(i)?.index === i;
  return !/^[\udc00-\udfff]/.test(s.slice(i)) && !/^\p{M}/u.test(s.slice(i));
}

function commonStart(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

function commonEnd(a: string, b: string): number {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

/**
 * What was changed to make `next` of `old`. What stands after the cursor was
 * there before; that tells which of two equal letters went. Autocorrect also
 * changes text elsewhere: then only the texts themselves tell.
 */
function findChange(old: string, next: string, caret: number): Change {
  let tail = next.length - caret;
  const fits = tail >= 0 && tail <= Math.min(old.length, next.length) && old.endsWith(next.slice(next.length - tail));
  if (!fits) tail = 0;
  const oldHead = old.slice(0, old.length - tail);
  const nextHead = next.slice(0, next.length - tail);
  let at = commonStart(oldHead, nextHead);
  tail += commonEnd(oldHead.slice(at), nextHead.slice(at));
  // Whole characters only: two emoji can have a half in common.
  while (!isBoundary(old, at) || !isBoundary(next, at)) at--;
  while (!isBoundary(old, old.length - tail) || !isBoundary(next, next.length - tail)) tail--;
  return { at, oldEnd: old.length - tail, text: next.slice(at, next.length - tail) };
}

function applyToAll(
  names: string[],
  selected: ReadonlySet<number>,
  index: number,
  next: string,
  { at, oldEnd, text }: Change,
  from: 'start' | 'end',
): ToolResult {
  const old = names[index]!;
  if (next === old) return { names, changed: 0, skipped: 0 };
  const out = [...names];
  out[index] = next;
  let changed = 1;
  let skipped = 0;
  for (const i of selected.has(index) ? selected : []) {
    if (i === index) continue;
    const name = names[i]!;
    const shift = from === 'end' ? name.length - old.length : 0;
    const [start, end] = [at + shift, oldEnd + shift];
    if (start < 0 || end > name.length || !isBoundary(name, start) || !isBoundary(name, end)) {
      skipped++;
      continue;
    }
    out[i] = name.slice(0, start) + text + name.slice(end);
    changed++;
  }
  return { names: out, changed, skipped };
}

/**
 * Makes the edit in one selected name at the same place, counted from the
 * start or the end, in all the others. Names without that place are skipped.
 *
 * `next` is the edited text of `index`; `caret` is where the cursor ended up.
 */
export function typeInAll(
  names: string[],
  selected: ReadonlySet<number>,
  index: number,
  next: string,
  caret: number,
  from: 'start' | 'end',
): ToolResult {
  return applyToAll(names, selected, index, next, findChange(names[index]!, next, caret), from);
}

/**
 * `typeInAll` when it is known what was selected before the edit. The texts
 * can't always tell: "Part" replaced by "P" looks like deleting "art", which
 * would leave another letter than P in a name that starts differently.
 */
export function replaceInAll(
  names: string[],
  selected: ReadonlySet<number>,
  index: number,
  next: string,
  { start, end, caret }: { start: number; end: number; caret: number },
  from: 'start' | 'end',
): ToolResult {
  const old = names[index]!;
  const textEnd = next.length - (old.length - end);
  const only =
    start < end && end <= old.length && textEnd >= start && next.startsWith(old.slice(0, start)) && next.endsWith(old.slice(end));
  if (!only) return typeInAll(names, selected, index, next, caret, from);
  return applyToAll(names, selected, index, next, { at: start, oldEnd: end, text: next.slice(start, textEnd) }, from);
}

// ------------------------------------------------------------------ twins

/**
 * Chapters with one `key` (the same time in the same file) are stored as one,
 * so what is done to one of them must show in the other, or Save would drop
 * it. `typed` is the name being typed in: it is never changed here. Without
 * it, a new name counts more than an original, and then the first one counts.
 */
export function linkTwins(keys: string[], originals: string[], before: string[], after: string[], typed?: number): string[] {
  if (before === after) return after;
  const groups = new Map<string, number[]>();
  keys.forEach((key, i) => {
    const group = groups.get(key);
    if (group) group.push(i);
    else groups.set(key, [i]);
  });
  if (groups.size === keys.length) return after;

  const out = [...after];
  for (const group of groups.values()) {
    const touched = group.filter((i) => after[i] !== before[i]);
    if (group.length < 2 || touched.length === 0) continue;
    const from = touched.find((i) => i === typed) ?? touched.find((i) => after[i] !== originals[i]) ?? touched[0]!;
    const isOriginal = after[from] === originals[from];
    for (const i of group) if (i !== from) out[i] = isOriginal ? originals[i]! : after[from]!;
  }
  return out;
}
