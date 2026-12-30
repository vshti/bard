/** Plan 5, part 2: Hardcover lets no page of another site have its pictures as data. The app itself may ask for them. */
import { CapacitorHttp } from '@capacitor/core';

const LIMIT_MS = 30_000;

/** `fetch` for one picture, through the phone's own network code. */
export const nativePicture: typeof fetch = async (input, init) => {
  init?.signal?.throwIfAborted();
  const { status, headers, data } = await CapacitorHttp.get({ url: String(input), responseType: 'blob', connectTimeout: LIMIT_MS, readTimeout: LIMIT_MS });
  init?.signal?.throwIfAborted();
  const type = Object.entries(headers).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '';
  const bytes = typeof data === 'string' ? Uint8Array.from(atob(data.replace(/\s/g, '')), (c) => c.charCodeAt(0)) : new Uint8Array();
  return new Response(status === 200 ? bytes : null, { status, headers: { 'Content-Type': type } });
};
