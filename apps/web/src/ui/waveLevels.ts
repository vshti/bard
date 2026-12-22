/**
 * Plan 1.3 Task 4: pure maths for the player wave visualizer.
 * No DOM, no stores — maps analyser frequency data to display bins.
 */

/**
 * Maps the 80 Hz–4 kHz voice band onto `out.length` bins on a log scale,
 * normalises each value to 0..1 (byte/255), and applies a centre weight
 * `exp(-d²·2.6)` where `d` is the distance from the centre in [0..1].
 *
 * @param freq      byte-frequency data from the analyser (length = fftSize/2)
 * @param sampleRate  AudioContext sample rate in Hz
 * @param fftSize   the analyser's fftSize (used to compute bin width)
 * @param out       destination Float32Array; length determines the number of bins
 */
export function binsForVoice(
  freq: Uint8Array,
  sampleRate: number,
  fftSize: number,
  out: Float32Array,
): void {
  const binCount = out.length;
  if (binCount === 0) return;

  // Frequency resolution: each analyser bin covers (sampleRate / fftSize) Hz.
  const hzPerBin = sampleRate / fftSize;
  const lowHz = 80;
  const highHz = 4_000;

  // Log-scale mapping: bin i in output maps to frequency
  //   lowHz * (highHz/lowHz)^(i/(binCount-1))
  // and we find the corresponding analyser bin index.
  const logRatio = Math.log(highHz / lowHz);

  for (let i = 0; i < binCount; i++) {
    const t = binCount > 1 ? i / (binCount - 1) : 0.5;
    const freqHz = lowHz * Math.exp(t * logRatio);
    // Analyser bin index for this frequency (clamped).
    const analyserBin = Math.min(
      Math.max(Math.round(freqHz / hzPerBin), 0),
      freq.length - 1,
    );
    // Normalise to 0..1.
    const normalised = freq[analyserBin] / 255;

    // Centre weight: d is distance from centre in [0..1].
    const d = Math.abs(t - 0.5) * 2; // maps [0..1] → [-1..1], then abs → [0..1]
    const weight = Math.exp(-d * d * 2.6);

    out[i] = normalised * weight;
  }
}

/**
 * Exponential smoothing in place on `prev`: rises toward `next` with
 * coefficient `attack`, falls with coefficient `release`. Attack > release
 * means the wave rises faster than it falls (natural for speech).
 *
 * @param prev    current smoothed levels; modified in place
 * @param next    target levels (not modified)
 * @param attack  rise coefficient (0..1); default 0.5
 * @param release fall coefficient (0..1); default 0.12
 */
export function smoothLevels(
  prev: Float32Array,
  next: Float32Array,
  attack = 0.5,
  release = 0.12,
): void {
  for (let i = 0; i < prev.length; i++) {
    const coeff = next[i] > prev[i] ? attack : release;
    prev[i] += (next[i] - prev[i]) * coeff;
  }
}