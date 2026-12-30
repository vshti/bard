/**
 * Plan 8: Google's Gemini for the demo and the tests. It has read nothing: its answers show what it was asked and sent.
 * Any key is right but one that begins with "wrong".
 */
import { FLASH, FLASH_LITE, GEMINI, type Model } from '../core/explain/gemini';

export interface Asked {
  model: Model;
  key: string;
  /** All that was sent, as one text. */
  sent: string;
  isNotes: boolean;
}

export class FakeGemini {
  readonly asked: Asked[] = [];
  /** Used up for today. */
  readonly usedUp = new Set<Model>();
  latencyMs = 0;
  offline = false;
  /** What the next questions, not notes, are answered with. */
  readonly answers: Array<(asked: Asked) => object | Response> = [];

  readonly fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith(`${GEMINI}/`)) throw new TypeError(`This is not Google: ${url}`);
    if (this.latencyMs) await new Promise((done) => setTimeout(done, this.latencyMs));
    if (this.offline) throw new TypeError('Failed to fetch');
    const key = new Headers(init?.headers).get('x-goog-api-key') ?? '';
    if (!key || key.startsWith('wrong')) return Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 });
    if (init?.method !== 'POST') return Response.json({ name: 'models/x' });
    const model = url.includes(FLASH_LITE) ? FLASH_LITE : FLASH;
    if (this.usedUp.has(model)) {
      return Response.json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }, { status: 429 });
    }
    const body = JSON.parse(String(init.body)) as { contents: Array<{ parts: Array<{ text: string }> }>; generationConfig: { responseSchema: { properties: object } } };
    const asked: Asked = { model, key, sent: body.contents.flatMap((c) => c.parts.map((p) => p.text)).join('\n\n'), isNotes: 'notes' in body.generationConfig.responseSchema.properties };
    this.asked.push(asked);
    const answer = asked.isNotes ? notes(asked.sent) : (this.answers.shift() ?? explain)(asked);
    if (answer instanceof Response) return answer;
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] }, finishReason: 'STOP' }] });
  };
}

const notes = (sent: string): object => ({
  notes: [...sent.matchAll(/^## Part (\d+) \[(.*)\]$/gm)].map(([, part, where]) => ({ part: Number(part), full: `All that happens in ${where}, told in a few lines.`, brief: `What happens in ${where}.` })),
});

function explain({ sent }: Asked): object {
  const question = /Their question: (.*)$/s.exec(sent)?.[1];
  if (question) return { text: `This would be the answer to “${question}”, from what you have read so far.` };
  const wheres = [...new Set([...sent.matchAll(/^\[(.+)\]$/gm)].map((m) => m[1]!))].slice(0, 2);
  return {
    text: 'This is the demo, so nobody was asked. Here you would read what the sentence means, and what is going on.',
    how: wheres.map((where) => ({ where, text: 'Something happened here that you need to know to follow the sentence.' })),
    matters: 'Here it says why the sentence matters at this point of the story.',
    open: 'Here it says what the book hasn’t told you yet.',
  };
}
