// @vitest-environment jsdom
/** Plan 8: what the sheet of an explained sentence says, and the card for the key. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { readable, writable } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AskError, type Explain, type Explaining, type ExplainStep, type Provider, type Turn } from '../../src/app/explain';
import { HAIKU, OPUS } from '../../src/core/explain/claude';
import { FLASH_LITE } from '../../src/core/explain/gemini';
import ExplainSheet from '../../src/ui/reader/ExplainSheet.svelte';
import WordSheet from '../../src/ui/reader/WordSheet.svelte';
import ExplainSettings from '../../src/ui/screens/ExplainSettings.svelte';

afterEach(cleanup);
const settle = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r));
  await tick();
};
const first: Turn = { question: null, at: '1', answer: { text: 'He is angry.', how: [{ where: 'Two', text: 'She left.' }], matters: 'It sets them apart.', open: 'Where she went.' } };
const status = (): string => screen.getByRole('status').textContent!;

type Unsaid<T> = T extends { who: Provider } ? Omit<T, 'who'> & { who?: Provider } : T;
function sheet(said: Unsaid<ExplainStep>, turns: Turn[] = [first]) {
  const step = ('is' in said && ['asking', 'waiting', 'failed'].includes(said.is) ? { who: 'gemini', ...said } : said) as ExplainStep;
  const it = { sentence: 'He never forgave her.', place: { chapter: 1, unit: 2 }, length: 21, turns: writable(turns), step: writable(step), ask: vi.fn(async () => {}), again: vi.fn(async () => {}) };
  render(ExplainSheet, { open: true, explaining: it as Explaining, onClose: vi.fn() });
  return it;
}

describe('the sheet', () => {
  it('shows the sentence, the answer in its parts, and a field for a question of one’s own', async () => {
    const it = sheet({ is: 'rest' });
    for (const text of ['He never forgave her.', 'He is angry.', 'How it came to this', 'Two', 'She left.', 'Why it matters', 'Not told yet', 'Where she went.']) screen.getByText(text);
    expect(status()).toBe('Answered.');
    // Nothing to tap but that: questions are theirs to write.
    expect(screen.getAllByRole('button').map((b) => b.textContent!.trim()).filter(Boolean)).toEqual(['Ask']);
    expect(screen.getByRole('button', { name: 'Ask' })).toHaveProperty('disabled', true);
    await fireEvent.input(screen.getByLabelText('Your question'), { target: { value: 'Who is she?' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(it.ask).toHaveBeenCalledWith('Who is she?');
    expect(screen.getByLabelText('Your question')).toHaveProperty('value', '');

    it.turns.set([first, { question: 'Who is she?', answer: null, at: '2' }]);
    it.step.set({ is: 'asking', who: 'gemini' });
    await tick();
    screen.getByRole('heading', { name: 'Who is she?' });
    expect(status()).toBe('Asking Gemini…');
    expect(screen.queryByLabelText('Your question')).toBeNull();
  });

  it.each<[Unsaid<ExplainStep>, string]>([
    [{ is: 'reading' }, 'Reading back…'],
    [{ is: 'notes', done: 1, of: 1 }, 'Catching up on the story…'],
    [{ is: 'notes', done: 2, of: 9 }, 'Catching up on the story, 2 of 9…'],
    [{ is: 'waiting' }, 'Google wants a short break between questions…'],
  ])('says what it is doing: %o', (step, says) => {
    sheet(step, []);
    expect(status()).toBe(says);
  });

  it('says what went wrong, and asks again', async () => {
    const it = sheet({ is: 'failed', why: 'used-up' }, [{ ...first, answer: null }]);
    expect(status()).toMatch(/^Today’s free questions are used up\. .* ask again after \d/);
    await fireEvent.click(screen.getByRole('button', { name: 'Ask again' }));
    expect(it.again).toHaveBeenCalled();
  });

  it('a question that was left open earlier can be asked again', () => {
    sheet({ is: 'rest' }, [first, { question: 'Why?', answer: null, at: '2' }]);
    expect(status()).toBe('“Why?” has no answer yet.');
    screen.getByRole('button', { name: 'Ask again' });
  });

  it('after a question that Gemini refuses, another can be asked', async () => {
    const it = sheet({ is: 'failed', why: 'blocked' }, [first, { question: 'Old?', answer: null, at: '2' }, { question: 'Why?', answer: null, at: '3' }]);
    expect(status()).toContain('gives no answer');
    const [old, latest] = screen.getAllByRole('button', { name: 'Ask again' });
    await fireEvent.click(old!);
    expect(it.again).toHaveBeenLastCalledWith('2');
    await fireEvent.click(latest!);
    expect(it.again).toHaveBeenLastCalledWith('3');
    await fireEvent.input(screen.getByLabelText('Your question'), { target: { value: 'Who?' } });
    await fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    expect(it.ask).toHaveBeenCalledWith('Who?');
  });

  it('says when an answer is from the smaller model, or lacks notes', () => {
    sheet({ is: 'rest' }, [{ ...first, model: FLASH_LITE, isThin: true }]);
    screen.getByText(/smaller model/);
    screen.getByText(/no notes on part of the story/);
  });

  it('names who is asked, and who answered', async () => {
    const it = sheet({ is: 'asking', who: 'claude' }, [first, { question: 'Why?', answer: { text: 'So.' }, model: OPUS, at: '2' }]);
    expect(status()).toBe('Asking Claude…');
    it.step.set({ is: 'failed', why: 'credit', who: 'claude' });
    await tick();
    expect(status()).toMatch(/API credit is used up, or a spending limit is reached/);
    it.step.set({ is: 'failed', why: 'offline', who: 'claude' });
    await tick();
    expect(status()).toMatch(/^Anthropic didn’t answer/);
    screen.getByText(/^Answered by Google’s Gemini and Anthropic’s Claude from/); // one kept from before there was Claude names nobody
    expect(screen.queryByText(/smaller model/)).toBeNull();
    it.turns.set([{ ...first, model: HAIKU }]);
    await tick();
    screen.getByText(/^From Claude’s smaller model/);
    screen.getByText(/^Answered by Anthropic’s Claude from/);
  });

  it('the text of the page is not here', () => {
    render(ExplainSheet, { open: true, explaining: null, isMissing: true, onClose: vi.fn() });
    expect(status()).toContain('isn’t on this device');
  });
});

it('a recap has a title and headings of its own, and no sentence', async () => {
  const turn: Turn = { question: null, at: '1', answer: { text: 'You were at the ferry.', how: [{ where: 'Two', text: 'She left.' }], people: [{ name: 'Marit', text: 'Keeps the ferry.' }] } };
  const it = { sentence: '', place: { chapter: 1, unit: 2 }, length: 0, turns: writable([turn]), step: writable<ExplainStep>({ is: 'rest' }), ask: vi.fn(), again: vi.fn() };
  render(ExplainSheet, { open: true, isRecap: true, explaining: it as Explaining, onClose: vi.fn() });
  screen.getByRole('dialog', { name: 'Where was I?' });
  for (const text of ['The story so far', 'Who is who', 'Marit', 'Keeps the ferry.']) screen.getByText(text);
  expect(document.querySelector('blockquote')).toBeNull();
  it.turns.set([{ ...turn, answer: null }]);
  await tick();
  expect(status()).toBe('There is no recap yet.');
});

it('a held word offers it only where it can', async () => {
  const props = { open: true, word: 'her', language: 'en', asked: {}, onPicture: vi.fn(), onClose: vi.fn(), dictionary: { isOnline: readable(false), lookUp: () => ({ own: Promise.resolve([]), online: Promise.resolve(null), article: Promise.resolve(null) }) } as never };
  const { rerender } = render(WordSheet, props);
  expect(screen.queryByRole('button', { name: 'Explain' })).toBeNull();
  const onExplain = vi.fn();
  await rerender({ ...props, onExplain });
  await fireEvent.click(screen.getByRole('button', { name: 'Explain' }));
  expect(onExplain).toHaveBeenCalled();
});

describe('the card in Settings', () => {
  function card(setKey: (key: string) => Promise<void>) {
    const keys = writable<Record<Provider, boolean>>({ gemini: false, claude: false });
    const provider = writable<Provider>('gemini');
    const has = (who: Provider, is: boolean): void => {
      keys.update((k) => ({ ...k, [who]: is }));
      if (is) provider.set(who);
    };
    const explain = {
      keys,
      provider,
      setKey: vi.fn(async (who: Provider, key: string) => (await setKey(key), has(who, true))),
      use: vi.fn(async (who: Provider) => provider.set(who)),
      forgetKey: vi.fn(async (who: Provider) => (has(who, false), provider.update((p) => (p === who ? 'gemini' : p)))),
    };
    render(ExplainSettings, { explain: explain as unknown as Explain });
    const type = async (value: string, label = 'Your Gemini key'): Promise<void> => {
      await fireEvent.input(screen.getByLabelText(label), { target: { value } });
      await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await settle();
    };
    return { explain, type };
  }

  it('keeps a key, never shows it again, and removes it', async () => {
    const { explain, type } = card(async () => {});
    expect(screen.getByLabelText('Your Gemini key')).toHaveProperty('type', 'password');
    await type(' my-made-up-key \n');
    expect(explain.setKey).toHaveBeenCalledWith('gemini', 'my-made-up-key');
    screen.getByText('Your Gemini key is on this device');
    expect(document.body.innerHTML).not.toContain('my-made-up-key');
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await settle();
    expect(explain.forgetKey).toHaveBeenCalled();
    expect(screen.getByLabelText('Your Gemini key')).toHaveProperty('value', '');
  });

  it('Claude beside Gemini: who has no key is only looked at', async () => {
    const { explain, type } = card(async () => {});
    const pressed = (): string => screen.getAllByRole('button', { pressed: true }).map((b) => b.textContent).join();
    await type('my-gemini-key');
    await fireEvent.click(screen.getByRole('button', { name: 'Claude' }));
    expect(pressed()).toBe('Claude');
    expect(explain.use).not.toHaveBeenCalled();
    screen.getByText('Until then, Gemini answers.');
    screen.getByText(/Claude costs money/);
    expect(document.body.textContent).toContain('sent only to Anthropic');
    await type('my-claude-key', 'Your Claude key');
    expect(explain.setKey).toHaveBeenLastCalledWith('claude', 'my-claude-key');
    screen.getByText('Your Claude key is on this device');
    await fireEvent.click(screen.getByRole('button', { name: 'Gemini' }));
    expect(explain.use).toHaveBeenCalledWith('gemini');
    screen.getByText('Your Gemini key is on this device');
    expect(document.body.textContent).toContain('sent only to Google');
    await fireEvent.click(screen.getByRole('button', { name: 'Claude' }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await settle();
    expect(explain.forgetKey).toHaveBeenCalledWith('claude');
    expect(pressed()).toBe('Claude');
    screen.getByLabelText('Your Claude key');
  });

  it.each<[string, Error, RegExp]>([
    ['a wrong key', new AskError('key'), /doesn’t know this key/],
    ['no connection', new AskError('offline'), /with a connection/],
    ['a device that keeps nothing', new Error('disk'), /couldn’t keep the key/],
  ])('%s', async (_, err, says) => {
    const { type } = card(() => Promise.reject(err));
    await type('my-made-up-key');
    expect(screen.getByRole('alert').textContent).toMatch(says);
    expect(screen.getByLabelText('Your Gemini key')).toHaveProperty('value', 'my-made-up-key');
  });

  it('what can’t be a key isn’t sent to Google', async () => {
    const { explain, type } = card(async () => {});
    await type('short');
    await type('a kéy with other letters');
    expect(explain.setKey).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/doesn’t know this key/);
  });
});
