/** Plan 4.1 Task 8: the picture on the clipboard, by Ctrl+V or by a button. */
const isPicture = (type: string): boolean => type.startsWith('image/');

/** What a `paste` event brings. */
export function pictureIn(data: DataTransfer | null): Blob | null {
  return [...(data?.files ?? [])].find((file) => isPicture(file.type)) ?? null;
}

/** For a press: the browser may ask first. Null also when it can't be read, or may not be. */
export async function readPicture(): Promise<Blob | null> {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find(isPicture);
      if (type) return await item.getType(type);
    }
  } catch {
    // No such thing in this browser, or not allowed.
  }
  return null;
}
