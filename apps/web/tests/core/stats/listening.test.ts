import { expect, test } from 'vitest';
import { ListenRecorder, type Heard } from '../../../src/core/stats/listening';
import cases from '../../fixtures/heard.json';

type Step = { file: string; ms: number; for: number; speed?: number; real?: number } | { wait: number } | { silent: number };

/** Also read by `HeardLogTest.kt`, which goes through the steps in the same way. */
test.each(cases)('$name', ({ steps, gives }) => {
  const heard: Heard[] = [];
  const recorder = new ListenRecorder((h) => heard.push(h));
  const start = 1_000_000;
  let now = start;
  for (const step of steps as Step[]) {
    if ('wait' in step) now += step.wait;
    else if ('silent' in step) {
      recorder.report(null, now);
      now += step.silent;
    } else {
      const speed = step.speed ?? 1;
      for (let t = 0; t <= step.for; t += 250) recorder.report({ book: 'b', file: step.file, ms: step.ms + t * (step.real ?? speed), speed }, now + t);
      now += step.for;
    }
  }
  recorder.report(null, now);
  expect(heard.map((h) => [h.file, h.fromMs, h.toMs, h.at - start, h.tookMs, h.speed])).toEqual(gives);
});

test('a cut gives what there is, and what follows goes on from it', () => {
  const heard: Heard[] = [];
  const recorder = new ListenRecorder((h) => heard.push(h));
  const at = (ms: number) => ({ book: 'b', file: 'f', ms, speed: 1 });
  for (let t = 0; t <= 8000; t += 250) recorder.report(at(t), t);
  recorder.cut(8000);
  for (let t = 8250; t <= 9000; t += 250) recorder.report(at(t), t);
  recorder.report(null, 9000);
  expect(heard.map((h) => [h.fromMs, h.toMs, h.tookMs])).toEqual([[0, 8000, 8000], [8000, 9000, 1000]]);
});
