/** Hands a file to the browser, which puts it where its downloads go. Whether the listener kept it, no page is told. */
const KEPT_MS = 60_000;

export async function download(name: string, file: Blob): Promise<boolean> {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), KEPT_MS); // iPhones ask first, and read it then
  return true;
}
