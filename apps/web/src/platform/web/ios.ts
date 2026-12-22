/**
 * iOS / iPadOS web detection, shared by the player's effects handover (A12)
 * and the Downloads screen's storage warning (plan 1.2 Task 12). iPhone/iPad
 * UA strings cover most devices; iPadOS 13+ Safari reports a desktop macOS UA
 * but exposes touch points.
 */
export function isIOSWeb(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  if (/iPad|iPhone|iPod/.test(ua)) return true;
  return /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
}
