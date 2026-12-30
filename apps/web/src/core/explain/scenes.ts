/** Plan 8: the earlier scenes that a question is about, found on this device. */
import { wordsOf, type Piece, type Words } from './text';

const WINDOW = 900;
const LONGEST_WINDOW = 2000;
/** In more of the windows than this a plain word says nothing. */
const COMMON = 0.12;
/** Beside the best window, one that is this much weaker is no help. */
const WEAK = 0.12;

function windowsOf(text: string, until: number): Piece[] {
  const windows: Piece[] = [];
  for (let from = 0; from < until; ) {
    let to = text.indexOf('\n', from + WINDOW) + 1;
    if (to <= 0 || to > from + LONGEST_WINDOW) to = text.lastIndexOf(' ', from + LONGEST_WINDOW) + 1;
    if (to <= from + WINDOW) to = from + LONGEST_WINDOW;
    windows.push({ from, to: Math.min(to, until) });
    from = to;
  }
  return windows;
}

/**
 * In the order of the story, `budget` characters at most. `until`: what comes from there on is sent anyway.
 * `asked`: the sentence and the questions; `near`: what stands just before it, as a sentence may say no more than "he".
 */
export function scenesFor({ text, until, words, asked, near, budget }: { text: string; until: number; words: Words; asked: string; near: string; budget: number }): Piece[] {
  const weights = new Map<string, number>();
  const names: string[] = [];
  for (const { plain } of wordsOf(near)) if (words.isName(plain)) weights.set(plain, 1);
  for (const { plain, isCapital } of wordsOf(asked)) {
    const isName = words.isName(plain);
    if (isName) {
      weights.set(plain, 3);
      names.push(plain);
    } else if ((plain.length > 3 || isCapital) && !weights.has(plain)) weights.set(plain, 1);
  }
  const windows = windowsOf(text, until);
  const counts = windows.map(() => new Map<string, number>());
  const inWindows = new Map<string, number>();
  const first = new Map<string, number>();
  let w = 0;
  for (const { plain, at } of wordsOf(text.slice(0, until))) {
    if (!weights.has(plain)) continue;
    while (at >= windows[w]!.to) w++;
    const count = counts[w]!;
    if (!count.has(plain)) inWindows.set(plain, (inWindows.get(plain) ?? 0) + 1);
    count.set(plain, (count.get(plain) ?? 0) + 1);
    if (!first.has(plain)) first.set(plain, w);
  }
  const scores = counts.map((count) => {
    let score = 0;
    for (const [plain, times] of count) {
      const share = inWindows.get(plain)! / windows.length;
      if (share > COMMON && !words.isName(plain)) continue;
      score += weights.get(plain)! * -Math.log(share * 0.9) * (1 + Math.log(times));
    }
    return score;
  });
  const best = Math.max(0, ...scores);
  // Where somebody comes in for the first time, whatever the score.
  const wanted = [...new Set(names)].flatMap((n) => first.get(n) ?? []);
  const others = scores.map((_, i) => i).filter((i) => scores[i]! > best * WEAK).sort((a, b) => scores[b]! - scores[a]! || b - a);
  const taken = new Set<number>();
  let room = budget;
  for (const i of [...wanted, ...others]) {
    const length = windows[i]!.to - windows[i]!.from;
    if (taken.has(i) || length > room) continue;
    taken.add(i);
    room -= length;
  }
  const scenes: Piece[] = [];
  for (const i of [...taken].sort((a, b) => a - b)) {
    const window = windows[i]!;
    const before = scenes.at(-1);
    if (before?.to === window.from) before.to = window.to;
    else scenes.push({ ...window });
  }
  return scenes;
}
