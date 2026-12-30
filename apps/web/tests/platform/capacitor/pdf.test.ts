/** Plan 6.4: a PDF goes to native in pieces, and comes back as pictures. */
import { expect, it, vi } from 'vitest';
import { PIECE, pdfReader } from '../../../src/platform/capacitor/pdf';

const plugin = () => ({
  putPdf: vi.fn(async (_o: { doc: number; first: boolean; base64: string }) => {}),
  openPdf: vi.fn(async () => ({ pages: 3 })),
  pdfPage: vi.fn(async () => ({ base64: btoa('jpeg') })),
  closePdf: vi.fn(async () => {}),
});

it('sends all of it in order, and asks for the pages by the same number', async () => {
  const p = plugin();
  const doc = await pdfReader(p)(new Blob([new Uint8Array(PIECE + 5)]));
  const sent = p.putPdf.mock.calls.map(([o]) => [o.first, atob(o.base64).length]);
  expect(sent).toEqual([[true, PIECE], [false, 5]]);
  const picture = await doc.page(2, 800);
  expect([doc.count, picture.type, await picture.text()]).toEqual([3, 'image/jpeg', 'jpeg']);
  doc.close();
  const id = p.putPdf.mock.calls[0]![0].doc;
  expect(p.pdfPage).toHaveBeenCalledWith({ doc: id, page: 2, width: 800 });
  expect(p.closePdf).toHaveBeenCalledWith({ doc: id });
});

it('one that native cannot read rejects, and is gone there', async () => {
  const p = plugin();
  p.openPdf.mockRejectedValue(new Error('failed'));
  await expect(pdfReader(p)(new Blob(['x']))).rejects.toThrow();
  expect(p.closePdf).toHaveBeenCalledOnce();
});
