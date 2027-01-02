/** What the apps for Windows and Android say about writing down audiobooks. */
import type { WriterStep } from '../app/spoken';
import type { Ask } from '../app/spokenAsks';
import type { EarName, ScribeTrouble } from '../platform/types';

export const percent = (part: number): string => `${Math.floor(part * 100)} %`;

export function leftText(ms: number | null): string {
  if (ms === null) return '';
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `about ${minutes} min left`;
  return `about ${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

export const WAITS: Record<Extract<WriterStep, { is: 'waiting' }>['why'], string> = {
  offline: 'Waiting for a connection. Bard goes on by itself.',
  signin: 'Google asks you to sign in again. After that Bard goes on by itself.',
  wifi: 'Waiting for Wi-Fi, as you chose it for downloads in Settings. Bard goes on by itself.',
  full: 'There is too little free space on this device. Bard needs more while it sets this up, and tries again by itself.',
  card: 'The graphics card is busy with something else, or its driver is too old. Bard tries again by itself. In Settings, you can choose the processor instead.',
};

export const EAR_TEXT: Record<EarName, { name: string; note: string }> = {
  card: { name: 'On the graphics card', note: 'The fewest mistakes, and the fastest.' },
  processor: { name: 'On the processor', note: 'Nearly as good, on any PC.' },
  parakeet: { name: 'On the processor, with Parakeet', note: 'What Bard had first. It can’t be told the names of a book.' },
};

export const FAILED: Partial<Record<ScribeTrouble, string>> = {
  gone: "Bard can't find the files of this book in Google Drive any more.",
  unknown: "Bard can't take the sound of this kind of file apart, so it can't write this book down.",
};
export const failedText = (why: ScribeTrouble): string => FAILED[why] ?? 'Something went wrong with this book. What was written so far is kept.';
export const STUCK = "Bard couldn't set up what it needs for listening. Try again.";

/** Of a book that the PC was asked for, on the device that asked. */
export function askedText({ answer }: Pick<Ask, 'answer'>): string {
  if (!answer) return 'Asked. Your PC begins when it looks the next time, every few minutes.';
  const { device, part, why, isOver } = answer;
  if (isOver) return `${device} couldn’t write this book down. ${why ? failedText(why) : ''}`.trim();
  if (why === 'offline') return `${device} waits for a connection, and goes on by itself.`;
  if (why === 'signin') return `${device} has to be signed in to Google again. Open Bard there.`;
  if (why === 'full') return `${device} has too little free space.`;
  if (why === 'card') return `The graphics card of ${device} is busy, or its driver is too old. Bard tries again by itself.`;
  if (why) return `${device} couldn’t set up what it needs for listening. Open Bard there and try again.`;
  return part === null ? `${device} has it on its list, and begins soon.` : `${device} is writing it down: ${percent(part)}`;
}
