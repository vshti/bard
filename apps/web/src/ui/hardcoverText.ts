/** Plan 5: how Bard speaks of Hardcover. */
import { HardcoverError, PAUSED, READ, READING, STOPPED, WANT, type Edition, type HardcoverProblem, type Status } from '../app/hardcover';
import { formatLength } from './libraryView';

export const STATUSES: Array<{ status: Status; name: string }> = [
  { status: WANT, name: 'Want to read' },
  { status: READING, name: 'Reading' },
  { status: READ, name: 'Read' },
  { status: PAUSED, name: 'Paused' },
  { status: STOPPED, name: 'Did not finish' },
];
export const statusName = (status: Status): string => STATUSES.find((s) => s.status === status)!.name;

export const WHY: Record<HardcoverProblem, string> = {
  offline: "Hardcover didn't answer. Try again with a connection.",
  signin: 'Hardcover ended the connection. Connect Bard again in Settings.',
  busy: 'Hardcover asks for a break. Try again in a minute.',
  scope: "Bard isn't allowed to do this on Hardcover. Disconnect in Settings, then connect again.",
  refused: "Hardcover didn't accept this.",
};
export const whyOf = (e: unknown): string => (e instanceof HardcoverError ? WHY[e.why] : "Bard couldn't store this on your device. Try again.");

const FORMATS = { physical: 'Printed book', audio: 'Audiobook', ebook: 'Ebook' };
/** "Audiobook, 10h 0m, Demo Audio, 2023". */
export function editionText(e: Edition | null): string {
  if (!e) return 'Any version';
  const length = e.format === 'audio' ? e.seconds && formatLength(e.seconds * 1000) : e.pages && `${e.pages} pages`;
  return [e.format ? FORMATS[e.format] : 'Version', length, e.publisher, e.year, e.language].filter(Boolean).join(', ');
}

export const percent = (fraction: number): string => `${Math.floor(fraction * 100)}%`;

/** Today, as the calendar on this device has it. */
export function dayText(d: Date = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}
