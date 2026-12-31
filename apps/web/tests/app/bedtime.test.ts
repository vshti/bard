import { describe, expect, it } from 'vitest';
import { clockValue, dueBedtime, endOfNight, isNight, minutesOf, parseBedtime, USUAL_BEDTIME } from '../../src/app/bedtime';

const at = (text: string): Date => new Date(text); // the time of this device
const night = { ...USUAL_BEDTIME, isOn: true };

describe('bedtime', () => {
  it('goes past midnight', () => {
    expect(['21:59', '22:00', '23:59', '00:00', '05:59', '06:00'].map((t) => isNight(night, at(`2026-12-30T${t}:00`)))).toEqual([false, true, true, true, true, false]);
  });

  it('can lie within one day, and two equal times are no night', () => {
    const nap = { ...night, from: 13 * 60, to: 15 * 60 };
    expect(['12:59', '13:00', '15:00'].map((t) => isNight(nap, at(`2026-12-30T${t}:00`)))).toEqual([false, true, false]);
    expect(isNight({ ...night, from: 60, to: 60 }, at('2026-12-30T01:00:00'))).toBe(false);
  });

  it('ends in the morning, whichever side of midnight it is', () => {
    const morning = at('2026-12-31T06:00:00').getTime();
    expect(endOfNight(night, at('2026-12-30T22:10:00'))).toBe(morning);
    expect(endOfNight(night, at('2026-12-31T05:59:00'))).toBe(morning);
  });

  it('starts nothing when it is off, by day, or after somebody switched it off that night', () => {
    const late = at('2026-12-30T23:00:00');
    expect(dueBedtime(night, 0, late)).toBe(30);
    expect(dueBedtime({ ...night, isOn: false }, 0, late)).toBeNull();
    expect(dueBedtime(night, 0, at('2026-12-30T12:00:00'))).toBeNull();
    expect(dueBedtime(night, endOfNight(night, late), late)).toBeNull();
    expect(dueBedtime(night, endOfNight(night, late), at('2026-12-31T22:00:00'))).toBe(30);
  });

  it('reads only what it wrote', () => {
    expect(parseBedtime(JSON.stringify(night))).toEqual(night);
    for (const bad of ['', '7', 'null', '{}', JSON.stringify({ ...night, from: 1440 }), JSON.stringify({ ...night, minutes: 0 })]) expect(parseBedtime(bad)).toBeNull();
    expect(clockValue(6 * 60 + 5)).toBe('06:05');
    expect([minutesOf('06:05'), minutesOf(''), minutesOf('24:00')]).toEqual([365, null, null]);
  });
});
