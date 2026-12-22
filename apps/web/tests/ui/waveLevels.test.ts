/**
 * Plan 1.3 Task 4: pure maths for the player wave. No DOM, no stores.
 */
import { describe, expect, it } from 'vitest';
import { binsForVoice, smoothLevels } from '../../src/ui/waveLevels';

describe('binsForVoice', () => {
  it('all-zero input gives all-zero bins', () => {
    const freq = new Uint8Array(1024); // all zeros
    const out = new Float32Array(24);
    binsForVoice(freq, 48_000, 2048, out);
    for (const v of out) expect(v).toBe(0);
  });

  it('a 300 Hz peak raises a middle bin more than the edge bins', () => {
    // 1024 bins at 48 kHz / fftSize 2048: each bin ≈ 23.4 Hz.
    const freq = new Uint8Array(1024);
    // 300 Hz → bin index round(300 / (48000/2048)) = round(12.8) = 13.
    const peakBin = Math.round(300 / (48_000 / 2048));
    freq[peakBin] = 255;
    // A little energy around the peak so neighbours are non-zero too.
    if (peakBin > 1) freq[peakBin - 1] = 64;
    if (peakBin < freq.length - 1) freq[peakBin + 1] = 64;

    const out = new Float32Array(24);
    binsForVoice(freq, 48_000, 2048, out);

    // Find the bin with the maximum value.
    let maxIdx = 0;
    for (let i = 1; i < out.length; i++) if (out[i] > out[maxIdx]) maxIdx = i;
    // The peak should be in the middle half of the output (voice band).
    expect(maxIdx).toBeGreaterThanOrEqual(4);
    expect(maxIdx).toBeLessThanOrEqual(19);
    // Edge bins (first and last) should be much lower than the peak.
    expect(out[0]).toBeLessThan(out[maxIdx]);
    expect(out[out.length - 1]).toBeLessThan(out[maxIdx]);
    // Values are normalised to 0..1.
    for (const v of out) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('smoothLevels', () => {
  it('smoothing rises faster than it falls', () => {
    const prev = new Float32Array(4); // start at 0
    const next = new Float32Array([1, 1, 1, 1]);

    // One step up: attack = 0.5 → prev moves halfway toward next.
    smoothLevels(prev, next, 0.5, 0.12);
    const afterRise = Array.from(prev);
    for (const v of afterRise) expect(v).toBeCloseTo(0.5, 5);

    // One step down: release = 0.12 → prev moves only 12% toward next (which is now 0).
    const nextDown = new Float32Array(4); // all zeros
    smoothLevels(prev, nextDown, 0.5, 0.12);
    const afterFall = Array.from(prev);
    for (const v of afterFall) expect(v).toBeCloseTo(0.5 * (1 - 0.12), 5);

    // The rise step (0.5) moved more than the fall step (0.12 * 0.5 = 0.06).
    expect(afterRise[0] - 0).toBeGreaterThan(0.5 - afterFall[0]);
  });
});