/** The text of an audiobook, written by the phone itself (`listen/` in the Android app). */
import type { Scribe, ScribeTrouble } from '../types';
import type { BardPlugin, IsOver } from './bridge';

/** What is told piece by piece, as a promise that ends with `over`. */
function toTheEnd<T extends object>(start: (cb: (news: (T & { over?: undefined }) | IsOver | null) => void) => Promise<string>, tell: (news: T) => void): Promise<void> {
  return new Promise((resolve, reject) => {
    const fail = (why: string | null): void => reject((why ?? 'failed') as ScribeTrouble);
    start((news) => {
      if (!news) return;
      if (!news.over) tell(news);
      else if (news.why === null) resolve();
      else fail(news.why);
    }).catch(() => fail(null));
  });
}

export const nativeScribe = (plugin: BardPlugin): Scribe => ({
  isMobile: true,
  state: () => plugin.scribe(),
  loadModel: (_ear, came) => toTheEnd<{ part: number }>((cb) => plugin.loadModel({}, cb), ({ part }) => came(part)),
  removeModel: () => plugin.removeModel(),
  writeDown: ({ bookId, title, fileId, size, fromMs }, heard) => toTheEnd<Parameters<typeof heard>[0]>((cb) => plugin.writeDown({ bookId, title, fileId, size, fromMs }, cb), heard),
  lineUp: (files) => void plugin.lineUp({ files }).catch(() => {}),
  stop: () => void plugin.stopWriting().catch(() => {}),
  rest: () => void plugin.restScribe().catch(() => {}),
});
