/** The sleep timer that starts by itself at night. */
export interface Bedtime {
  isOn: boolean;
  /** Minutes after midnight. The end can be on the next day. */
  from: number;
  to: number;
  /** How long the timer is. */
  minutes: number;
}
export const USUAL_BEDTIME: Bedtime = { isOn: false, from: 22 * 60, to: 6 * 60, minutes: 30 };
export const LONGEST_SLEEP = 12 * 60;

const DAY = 24 * 60;
const isWhole = (v: unknown, least: number, most: number): v is number => Number.isInteger(v) && (v as number) >= least && (v as number) <= most;

export function parseBedtime(raw: string): Bedtime | null {
  try {
    const { isOn, from, to, minutes } = JSON.parse(raw) as Partial<Bedtime>;
    return typeof isOn === 'boolean' && isWhole(from, 0, DAY - 1) && isWhole(to, 0, DAY - 1) && isWhole(minutes, 1, LONGEST_SLEEP) ? { isOn, from, to, minutes } : null;
  } catch {
    return null;
  }
}

/** Two equal times are no night. */
export function isNight({ from, to }: Bedtime, at: Date): boolean {
  const now = at.getHours() * 60 + at.getMinutes();
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

/** When the night that it is at `at` ends; the next one's end by day. */
export function endOfNight({ to }: Bedtime, at: Date): number {
  const end = new Date(at);
  end.setHours(Math.floor(to / 60), to % 60, 0, 0);
  if (end <= at) end.setDate(end.getDate() + 1);
  return end.getTime();
}

/** The minutes of the timer that should start now. `offUntil`: the listener switched one off, and wants none that night. */
export function dueBedtime(b: Bedtime, offUntil: number, at: Date): number | null {
  return b.isOn && at.getTime() >= offUntil && isNight(b, at) ? b.minutes : null;
}

export const clockValue = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
export function minutesOf(value: string): number | null {
  const [h, m] = value.split(':').map(Number);
  return h !== undefined && m !== undefined && isWhole(h, 0, 23) && isWhole(m, 0, 59) ? h * 60 + m : null;
}
