// @vitest-environment jsdom
/** Plan 8: what the sheet of an explained sentence says, and the card for the key. */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { readable, writable } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FLASH_LITE, GeminiError, type Explain, type Explaining, type ExplainStep, type Turn } from '../../src/app/explain';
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

function sheet(step: ExplainStep, turns: Turn[] = [first]) {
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
    it.step.set({ is: 'asking' });
    await tick();
    screen.getByRole('heading', { name: 'Who is she?' });
    expect(status()).toBe('Asking Gemini…');
    expect(screen.queryByLabelText('Your question')).toBeNull();
  });

  it.each<[ExplainStep, string]>([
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

  it('the text of the page is not here', () => {
    render(ExplainSheet, { open: true, explaining: null, isMissing: true, onClose: vi.fn() });
    expect(status()).toContain('isn’t on this device');
  });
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
    const hasKey = writable(false);
    const explain = { hasKey, setKey: vi.fn(setKey), forgetKey: vi.fn(async () => hasKey.set(false)) };
    render(ExplainSettings, { explain: explain as unknown as Explain });
    const type = async (value: string): Promise<void> => {
      await fireEvent.input(screen.getByLabelText('Your Gemini key'), { target: { value } });
      await fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      await settle();
    };
    return { explain, hasKey, type };
  }

  it('keeps a key, never shows it again, and removes it', async () => {
    const { explain, hasKey, type } = card(async () => hasKey.set(true));
    expect(screen.getByLabelText('Your Gemini key')).toHaveProperty('type', 'password');
    await type(' my-made-up-key \n');
    expect(explain.setKey).toHaveBeenCalledWith('my-made-up-key');
    screen.getByText('Your Gemini key is on this device');
    expect(document.body.innerHTML).not.toContain('my-made-up-key');
    await fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await settle();
    expect(explain.forgetKey).toHaveBeenCalled();
    expect(screen.getByLabelText('Your Gemini key')).toHaveProperty('value', '');
  });

  it.each<[string, Error, RegExp]>([
    ['a wrong key', new GeminiError('key'), /doesn’t know this key/],
    ['no connection', new GeminiError('offline'), /with a connection/],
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
