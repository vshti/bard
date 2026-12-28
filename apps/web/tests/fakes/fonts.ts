/** The parts of a font file that Bard reads. No letters. */
type Name = [platform: number, language: number, id: number, text: string];
export const wide = (s: string): number[] => [...s].flatMap((c) => [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]);
const u16 = (n: number): number[] => [(n >> 8) & 255, n & 255];
const u32 = (n: number): number[] => [...u16(n >>> 16), ...u16(n & 0xffff)];
const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));

export function font({ names, weight = 400, italic = false, variable = false, pack }: { names: Name[]; weight?: number; italic?: boolean; variable?: boolean; pack?: (b: Uint8Array) => Uint8Array }): Uint8Array<ArrayBuffer> {
  const texts = names.map(([platform, , , text]) => (platform === 3 ? wide(text) : ascii(text)));
  let at = 0;
  const records = names.flatMap(([platform, language, id], i) => {
    const record = [platform, 1, language, id, texts[i]!.length, at].flatMap(u16);
    at += texts[i]!.length;
    return record;
  });
  const os2 = new Array<number>(96).fill(0);
  [os2[4], os2[5]] = u16(weight);
  os2[63] = italic ? 1 : 0;
  const tables: Array<[string, Uint8Array]> = [
    ['OS/2', new Uint8Array(os2)],
    ...(variable ? [['fvar', new Uint8Array(16)] as [string, Uint8Array]] : []),
    ['name', new Uint8Array([...u16(0), ...u16(names.length), ...u16(6 + records.length), ...records, ...texts.flat()])],
  ];
  const head = pack ? 44 : 12;
  const row = pack ? 20 : 16;
  let from = head + row * tables.length;
  const rows: number[] = [];
  const body: number[] = [];
  for (const [tag, whole] of tables) {
    const small = pack?.(whole);
    const bytes = small && small.length < whole.length ? small : whole;
    rows.push(...ascii(tag), ...(pack ? [...u32(from), ...u32(bytes.length), ...u32(whole.length), ...u32(0)] : [...u32(0), ...u32(from), ...u32(bytes.length)]));
    body.push(...bytes);
    from += bytes.length;
  }
  const start = pack ? [...ascii('wOFF'), ...u32(0x00010000), ...u32(0), ...u16(tables.length)] : [...u32(0x00010000), ...u16(tables.length)];
  return new Uint8Array([...start, ...new Array<number>(head - start.length).fill(0), ...rows, ...body]);
}
