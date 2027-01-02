/** Device identity (A14; plan 1.2 Task 0, split out of `ui/stores/app.ts`). */
import type { KeyValueStore } from '../platform/types';

export interface DeviceIdentity {
  id: string;
  name: string;
}

const DEVICE_KEY = 'device';

/** Default device name from the user agent (A14); editable in Settings (Task 17). */
export function defaultDeviceName(userAgent: string): string {
  if (/iPad/i.test(userAgent)) return 'iPad';
  if (/iPhone|iPod/i.test(userAgent)) return 'iPhone';
  if (/Android/i.test(userAgent)) return 'Android';
  if (/Windows/i.test(userAgent)) return 'Windows';
  // An iPad's Safari says that it is a Mac, but no Mac has a touch screen.
  if (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1) return 'iPad';
  return 'Browser';
}

function newDeviceId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  // Fallback for environments without crypto.randomUUID.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/** Loads — or creates and persists — this device's identity (A14). */
export async function loadDeviceIdentity(
  store: KeyValueStore,
  userAgent: string = typeof navigator !== 'undefined' ? navigator.userAgent : '',
): Promise<DeviceIdentity> {
  const existing = await store.get<DeviceIdentity>(DEVICE_KEY);
  if (
    existing &&
    typeof existing.id === 'string' &&
    existing.id &&
    typeof existing.name === 'string' &&
    existing.name
  ) {
    // Earlier versions took an iPad for any browser.
    if (existing.name !== 'Browser' || defaultDeviceName(userAgent) === 'Browser') return existing;
    const known = { id: existing.id, name: defaultDeviceName(userAgent) };
    await store.set(DEVICE_KEY, known);
    return known;
  }
  const identity: DeviceIdentity = { id: newDeviceId(), name: defaultDeviceName(userAgent) };
  await store.set(DEVICE_KEY, identity);
  return identity;
}

/** Renames the device, keeping the id stable (Settings, Task 17). */
export async function setDeviceName(store: KeyValueStore, name: string): Promise<DeviceIdentity> {
  const current = await loadDeviceIdentity(store);
  const next: DeviceIdentity = { id: current.id, name: name.trim() || current.name };
  await store.set(DEVICE_KEY, next);
  return next;
}
