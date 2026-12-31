/**
 * Loud scenes made calmer: what is louder than speech, for longer than a word, is turned down, and speech stays as it
 * is. It goes by how loud all of the sound is, so a voice over loud music is turned down with it. `Calm.kt` is the same
 * for Android.
 */

/** Mean loudness in dB of full scale. Narration is mastered to -23 to -18. */
const LEVEL_DB = -16;
/** Above the level, so many dB become one. */
const RATIO = 6;
/** The bend at the level is this wide. */
const KNEE_DB = 6;
/** Loudness is that of about so long: more than a syllable. */
const HEARD_S = 0.2;
const DOWN_S = 0.06;
/** Slowly up again, or each breath of a fight would jump out. */
const UP_S = 0.8;
/** Samples between two looks at it. */
const STEP = 64;

const lessDb = (db: number): number => {
  const over = db - LEVEL_DB;
  const bent = over <= -KNEE_DB / 2 ? 0 : over >= KNEE_DB / 2 ? over : (over + KNEE_DB / 2) ** 2 / (2 * KNEE_DB);
  return bent * (1 - 1 / RATIO);
};

export class Calm {
  private readonly heard: number;
  private readonly down: number;
  private readonly up: number;
  private power = 0;
  private cutDb = 0;
  private gain = 1;
  private slope = 0;
  private sum = 0;
  private count = 0;

  constructor(sampleRate: number) {
    const keep = (seconds: number): number => Math.exp(-STEP / (sampleRate * seconds));
    this.heard = keep(HEARD_S);
    this.down = keep(DOWN_S);
    this.up = keep(UP_S);
  }

  /** `out` may be `input`. Switched off it goes back to the full sound without a jump. */
  process(input: readonly Float32Array[], out: readonly Float32Array[], on: boolean): void {
    const channels = Math.min(input.length, out.length);
    const length = input[0]?.length ?? 0;
    for (let i = 0; i < length; i++) {
      for (let c = 0; c < channels; c++) {
        const x = input[c]![i]!;
        this.sum += (x * x) / channels;
        out[c]![i] = x * this.gain;
      }
      this.gain += this.slope;
      if (++this.count === STEP) this.look(on);
    }
  }

  private look(on: boolean): void {
    const now = this.sum / STEP;
    this.sum = this.count = 0;
    this.power = now + (this.power - now) * this.heard;
    const want = on ? lessDb(10 * Math.log10(this.power + 1e-12)) : 0;
    this.cutDb = want + (this.cutDb - want) * (want > this.cutDb || !on ? this.down : this.up);
    if (want === 0 && this.cutDb < 0.01) this.cutDb = 0;
    this.slope = (10 ** (-this.cutDb / 20) - this.gain) / STEP;
    if (this.cutDb === 0 && Math.abs(this.slope) < 1e-9) {
      this.gain = 1;
      this.slope = 0;
    }
  }
}
