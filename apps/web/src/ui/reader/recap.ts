/** "Where was I?": when it is offered, and what the bar says. */

const DAY_MS = 24 * 3_600_000;
/** Who reads along finds a recap of no use. */
export const AWAY_DAYS = 21;
/** In units, a character each: before that there is no story to tell again. */
export const LEAST_READ = 8_000;
/** Turned so many pages, they are back in the story. */
export const RECAP_STAYS_TURNS = 10;

export function isLongAgo(readBefore: number | null | undefined, now: number): boolean {
  return !!readBefore && now - readBefore >= AWAY_DAYS * DAY_MS;
}

export function awayText(readBefore: number, now: number, how = 'read'): string {
  const days = Math.floor((now - readBefore) / DAY_MS);
  const of = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
  if (days >= 365) return `Last ${how} over ${of(Math.floor(days / 365), 'year')} ago.`;
  return `Last ${how} ${days < 61 ? of(Math.floor(days / 7), 'week') : of(Math.floor(days / 30.5), 'month')} ago.`;
}
