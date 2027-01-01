import { ASK_KEY_AFTER_KEY as KEY } from '../platform/web/storageKeys';

/** When Bard may ask again for a Google key of the listener's own, on this device alone. */
const DAYS = 3;

export function untilLater(now = Date.now()): boolean {
  try {
    return now < Number(localStorage.getItem(KEY) ?? 0);
  } catch {
    return false;
  }
}
export function putOff(now = Date.now()): void {
  try {
    localStorage.setItem(KEY, String(now + DAYS * 24 * 60 * 60 * 1000));
  } catch {
    // It asks again at the next start.
  }
}
