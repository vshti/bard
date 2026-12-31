/** How long this listener's sleep timers are. */
export const SLEEP_MINUTES = [15, 30, 45, 60];
const KEPT = 10;

/** `last`: the lengths that were set, the newest at the end. */
export const withLength = (last: number[], minutes: number): number[] => [...last, minutes].slice(-KEPT);

/** The one that was set most often lately, and of those the last. */
export function usualLength(last: number[]): number | null {
  const often = new Map<number, number>();
  for (const m of last) often.set(m, (often.get(m) ?? 0) + 1);
  let usual: number | null = null;
  for (const m of [...last].reverse()) if (usual === null || often.get(m)! > often.get(usual)!) usual = m;
  return usual;
}

/** The usual one comes first. */
export function offeredLengths(last: number[]): number[] {
  const usual = usualLength(last);
  return usual === null ? SLEEP_MINUTES : [usual, ...SLEEP_MINUTES.filter((m) => m !== usual)];
}
