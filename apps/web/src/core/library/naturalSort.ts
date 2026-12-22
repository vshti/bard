const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Natural, case-insensitive comparison ("P2" < "P10"). */
export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

/** Series position: the number after `#` if present, else the first standalone integer, else null. */
export function seriesOrderKey(name: string): number | null {
  const hash = /#\s*(\d+)/.exec(name);
  if (hash) return parseInt(hash[1], 10);
  const standalone = /(?<![\p{L}\d])(\d+)(?![\p{L}\d])/u.exec(name);
  return standalone ? parseInt(standalone[1], 10) : null;
}
