/**
 * Safari refuses audio served without a type (Chromium sniffs it), so on an
 * iPad the demo's .m4b books did nothing when Play was pressed.
 */
import { expect, test } from '@playwright/test';

test('demo audio is served with an audio type, also for ranges', async ({ request }) => {
  for (const [file, type] of [
    ['chapters.m4b', 'audio/mp4'],
    ['vbr-xing.mp3', 'audio/mpeg'],
  ]) {
    const res = await request.get(`/demo/audio/${file}`, { headers: { Range: 'bytes=0-1' } });
    expect(res.status(), file).toBe(206);
    expect(res.headers()['content-type'], file).toBe(type);
  }
});
