/**
 * Plan 8: Google's Gemini and Anthropic's Claude for the demo and the tests. They have read nothing: their answers show what they were
 * asked and sent. Any key is right but one that begins with "wrong".
 */
import { CLAUDE, HAIKU, OPUS, type ClaudeModel } from '../core/explain/claude';
import { FLASH, FLASH_LITE, GEMINI, type GeminiModel } from '../core/explain/gemini';

export interface Asked {
  model: GeminiModel | ClaudeModel;
  key: string;
  /** All that was sent, as one text. */
  sent: string;
  isNotes: boolean;
}

export class FakeAi {
  readonly asked: Asked[] = [];
  /** Of Gemini's: used up for today. */
  readonly usedUp = new Set<GeminiModel>();
  /** Claude's account. */
  hasCredit = true;
  latencyMs = 0;
  offline = false;
  /** What the next questions, not notes, are answered with. */
  readonly answers: Array<(asked: Asked) => object | Response> = [];

  readonly fetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (![GEMINI, CLAUDE].some((host) => url.startsWith(`${host}/`))) throw new TypeError(`This is neither of them: ${url}`);
    if (this.latencyMs) await new Promise((done) => setTimeout(done, this.latencyMs));
    if (this.offline) throw new TypeError('Failed to fetch');
    return url.startsWith(CLAUDE) ? this.claude(init) : this.gemini(url, init);
  };

  private answer(asked: Asked): object | Response {
    this.asked.push(asked);
    return asked.isNotes ? notes(asked.sent) : (this.answers.shift() ?? explain)(asked);
  }

  private claude(init?: RequestInit): Response {
    const headers = new Headers(init?.headers);
    const key = headers.get('x-api-key') ?? '';
    const no = (status: number, type: string): Response => Response.json({ type: 'error', error: { type, message: 'No.' } }, { status });
    if (!key || key.startsWith('wrong') || headers.get('anthropic-dangerous-direct-browser-access') !== 'true') return no(401, 'authentication_error');
    if (init?.method !== 'POST') return Response.json({ type: 'model', id: OPUS });
    if (!this.hasCredit) return no(400, 'invalid_request_error');
    const body = JSON.parse(String(init.body)) as { model: ClaudeModel; messages: Array<{ role: string; content: string }>; output_config: { format: { schema: { properties: object } } } };
    if (![OPUS, HAIKU].includes(body.model)) return no(404, 'not_found_error');
    const answer = this.answer({ model: body.model, key, sent: body.messages.map((m) => m.content).join('\n\n'), isNotes: 'notes' in body.output_config.format.schema.properties });
    if (answer instanceof Response) return answer;
    return Response.json({ type: 'message', role: 'assistant', model: body.model, content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text: JSON.stringify(answer) }], stop_reason: 'end_turn' });
  }

  private gemini(url: string, init?: RequestInit): Response {
    const key = new Headers(init?.headers).get('x-goog-api-key') ?? '';
    if (!key || key.startsWith('wrong')) return Response.json({ error: { code: 400, status: 'INVALID_ARGUMENT', details: [{ reason: 'API_KEY_INVALID' }] } }, { status: 400 });
    if (init?.method !== 'POST') return Response.json({ name: 'models/x' });
    const model = url.includes(FLASH_LITE) ? FLASH_LITE : FLASH;
    if (this.usedUp.has(model)) {
      return Response.json({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', details: [{ violations: [{ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' }] }] } }, { status: 429 });
    }
    const body = JSON.parse(String(init.body)) as { contents: Array<{ parts: Array<{ text: string }> }>; generationConfig: { responseSchema: { properties: object } } };
    const answer = this.answer({ model, key, sent: body.contents.flatMap((c) => c.parts.map((p) => p.text)).join('\n\n'), isNotes: 'notes' in body.generationConfig.responseSchema.properties });
    if (answer instanceof Response) return answer;
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(answer) }] }, finishReason: 'STOP' }] });
  }
}

const notes = (sent: string): object => ({
  notes: [...sent.matchAll(/^## Part (\d+) \[(.*)\]$/gm)].map(([, part, where]) => ({ part: Number(part), full: `All that happens in ${where}, told in a few lines.`, brief: `What happens in ${where}.` })),
});

function explain({ sent }: Asked): object {
  const question = /Their question: (.*)$/s.exec(sent)?.[1];
  if (question) return { text: `This would be the answer to “${question}”, from what you have read so far.` };
  const wheres = [...new Set([...sent.matchAll(/^\[(.+)\]$/gm)].map((m) => m[1]!))].slice(0, 2);
  if (sent.includes('Tell them the story of this book.')) {
    return {
      text: 'This is the demo, so nobody was asked. Here you would read how the book ended.',
      how: wheres.map((where) => ({ where, text: 'Something happened here that you need to know for the next book.' })),
      people: [{ name: 'Marit', text: 'Here it says where she stands at the end.' }],
      open: 'Here it says what the book leaves open.',
    };
  }
  if (sent.includes('Tell them where they were.')) {
    return {
      text: 'This is the demo, so nobody was asked. Here you would read where you stopped, and what is going on there.',
      how: wheres.map((where) => ({ where, text: 'Something happened here that you need to know to read on.' })),
      people: [{ name: 'Marit', text: 'Here it says who she is.' }],
      open: 'Here it says what the book hasn’t told you yet.',
    };
  }
  return {
    text: 'This is the demo, so nobody was asked. Here you would read what the sentence means, and what is going on.',
    how: wheres.map((where) => ({ where, text: 'Something happened here that you need to know to follow the sentence.' })),
    matters: 'Here it says why the sentence matters at this point of the story.',
    open: 'Here it says what the book hasn’t told you yet.',
  };
}
