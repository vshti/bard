/**
 * Plan 8: asks Anthropic's Claude with the reader's own key, which is in a header and nowhere else. Every question
 * costs them money, so nothing is asked twice but where it may help.
 */
import { answerIn, askEach, AskError, BUSY_MS, CHECK_MS, dict, list, send, sleepFor, UNSAID_MS, type Asker, type Fate, type Json } from './asking';

export const CLAUDE = 'https://api.anthropic.com';
export const OPUS = 'claude-opus-5-6';
export const HAIKU = 'claude-haiku-5-5';
export type ClaudeModel = typeof OPUS | typeof HAIKU;

/** It thinks first, and says nothing until it is done. */
const ANSWER_MS = 180_000;
/** With what it thinks. Only what it uses is paid. */
const MOST_TOKENS = 16_000;
const MOST_NOTES_TOKENS = 32_000;

export function createClaude({ fetchFn, key, sleep = sleepFor }: {
  fetchFn: typeof fetch;
  /** Null: there is none. */
  key(): Promise<string | null>;
  sleep?(ms: number): Promise<void>;
}): Asker<ClaudeModel> {
  const to = (path: string, withKey: string, body: object | null, limitMs: number): ReturnType<typeof send> =>
    send(
      fetchFn,
      `${CLAUDE}/v1/${path}`,
      // The last one: this is a page, and the key is the reader's own.
      { 'x-api-key': withKey, 'anthropic-version': '2026-10-21', 'anthropic-dangerous-direct-browser-access': 'true' },
      body,
      limitMs,
    );

  function fateOf<T>(status: number, json: Json, headers: Headers, read: (json: unknown) => T | null): Fate<T> {
    if (status === 401 || status === 403) throw new AskError('key');
    // Also a 400: Anthropic says so when a limit of one's own is reached, and gives no other sign than words.
    if (status === 402 || status === 400) return { is: 'credit' };
    if (status === 429) {
      if (dict(dict(json.error).details).error_code === 'enforced_spend_limit_reached') return { is: 'credit' };
      const seconds = Number(headers.get('retry-after') ?? NaN);
      return { is: 'wait', ms: seconds >= 0 ? Math.ceil(seconds * 1000) : UNSAID_MS };
    }
    if (status >= 500) return { is: 'wait', ms: BUSY_MS };
    if (status !== 200) return { is: 'odd' };
    if (json.stop_reason === 'refusal') return { is: 'blocked' };
    if (json.stop_reason !== 'end_turn') return { is: 'odd' }; // cut short, or not in the form that was asked for
    return answerIn(list(json.content).filter((c) => c.type === 'text').map((c) => String(c.text ?? '')).join(''), read);
  }

  return {
    async ask(question, onWait) {
      const mine = await key();
      if (!mine) throw new AskError('key');
      const { isNotes, said, schema, read } = question;
      return askEach(
        isNotes ? [HAIKU] : [OPUS, HAIKU],
        question,
        async (model, system) => {
          const { status, json, headers } = await to(
            'messages',
            mine,
            {
              model,
              max_tokens: isNotes ? MOST_NOTES_TOKENS : MOST_TOKENS,
              system,
              messages: said.map(({ role, text }) => ({ role: role === 'model' ? 'assistant' : 'user', content: text })),
              output_config: { effort: isNotes ? 'low' : 'medium', format: { type: 'json_schema', schema } },
            },
            ANSWER_MS,
          );
          return fateOf(status, json, headers, read);
        },
        sleep,
        onWait,
      );
    },

    async check(mine) {
      const { status } = await to(`models/${OPUS}`, mine, null, CHECK_MS);
      if (status === 401 || status === 403) throw new AskError('key');
      if (status !== 200) throw new AskError(status >= 500 || status === 429 ? 'busy' : 'odd');
    },
  };
}
