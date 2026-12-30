<script lang="ts">
  /** Plan 8: what a sentence means and how the story got there, and more questions about it. */
  import { tick } from 'svelte';
  import { readable } from 'svelte/store';
  import { FLASH_LITE, type Explaining, type ExplainStep, type ExplainWhy, type Turn } from '../../app/explain';
  import { endOfDay } from '../../core/explain/gemini';
  import Sheet from '../components/Sheet.svelte';

  let {
    open,
    explaining,
    isMissing = false,
    onClose,
  }: {
    open: boolean;
    /** Null: on its way. */
    explaining: Explaining | null;
    /** The text of the page can't be read. */
    isMissing?: boolean;
    onClose: () => void;
  } = $props();

  const NONE = readable<Turn[]>([]);
  const READING = readable<ExplainStep>({ is: 'reading' });
  const turns = $derived(explaining?.turns ?? NONE);
  const step = $derived(explaining?.step ?? READING);

  const hour = (): string => new Date(endOfDay(Date.now())).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const WHY: Record<ExplainWhy, () => string> = {
    key: () => 'Google doesn’t accept your Gemini key. You can add another one in Settings.',
    'used-up': () => `Today’s free questions are used up. This one is kept: ask again after ${hour()}.`,
    blocked: () => 'Gemini gives no answer about this passage. That can happen with violent scenes, or when an answer comes too close to the book’s own words.',
    busy: () => 'Gemini is busy. Try again in a minute.',
    offline: () => 'Google didn’t answer. Try again with a connection.',
    place: () => 'Google doesn’t offer Gemini’s free plan where you are.',
    odd: () => 'Gemini’s answer was of no use. Try again.',
    text: () => 'Part of this book isn’t on this device, and Google Drive didn’t answer.',
    spoiler: () => 'Bard held this answer back: it named something that you haven’t come to yet.',
  };
  const isIdle = $derived($step.is === 'rest' || $step.is === 'failed');
  /** The latest without an answer; the others say so at their place. */
  const unanswered = $derived(isIdle ? ($turns.filter((t) => !t.answer).at(-1) ?? null) : null);
  const status = $derived.by(() => {
    if (isMissing) return WHY.text();
    switch ($step.is) {
      case 'reading': return 'Reading back…';
      case 'notes': return $step.of > 1 ? `Catching up on the story, ${$step.done} of ${$step.of}…` : 'Catching up on the story…';
      case 'asking': return 'Asking Gemini…';
      case 'waiting': return 'Google wants a short break between questions…';
      case 'failed': return WHY[$step.why]();
      default: return unanswered ? (unanswered.question ? `“${unanswered.question}” has no answer yet.` : 'This sentence has no answer yet.') : '';
    }
  });

  let words = $state('');
  let last = $state<HTMLElement | null>(null);
  let sheet = $state<HTMLElement | null>(null);
  async function ask(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (!words.trim()) return;
    void explaining?.ask(words);
    words = '';
    await tick();
    // The field is gone while it is being answered.
    last?.focus({ preventScroll: true });
    last?.scrollIntoView?.({ block: 'start' });
  }
  async function again(at?: string): Promise<void> {
    void explaining?.again(at);
    await tick();
    (last ?? sheet)?.focus({ preventScroll: true }); // the button is gone too
  }
  const latest = $derived($turns.filter((t) => t.question !== null).at(-1) ?? null);
</script>

<Sheet {open} title="Explain" {onClose}>
  <div class="explain" tabindex="-1" bind:this={sheet}>
    {#if explaining}<blockquote class="explain-sentence">{explaining.sentence}</blockquote>{/if}
    {#each $turns as turn (turn.at)}
      {#if turn.question !== null}
        {#if turn === latest}<h3 class="explain-asked" tabindex="-1" bind:this={last}>{turn.question}</h3>{:else}<h3 class="explain-asked">{turn.question}</h3>{/if}
      {/if}
      {#if turn.answer}
        <p class={turn.question === null ? 'explain-first' : ''}>{turn.answer.text}</p>
        {#if turn.answer.how}
          <h3 class="reader-group">How it came to this</h3>
          <ol class="explain-how">
            {#each turn.answer.how as { where, text }, i (i)}<li>{#if where}<b>{where}</b>{/if}{text}</li>{/each}
          </ol>
        {/if}
        {#if turn.answer.matters}<h3 class="reader-group">Why it matters</h3><p>{turn.answer.matters}</p>{/if}
        {#if turn.answer.open}<h3 class="reader-group">Not told yet</h3><p>{turn.answer.open}</p>{/if}
        {#if turn.isThin}<p class="word-source">Bard has no notes on part of the story, so this may miss something.</p>{/if}
        {#if turn.model === FLASH_LITE}<p class="word-source">From Gemini’s smaller model: the larger one was busy, or used up for today.</p>{/if}
      {:else if isIdle && turn !== unanswered}
        <p class="reader-note">No answer. <button class="explain-again" onclick={() => void again(turn.at)}>Ask again</button></p>
      {/if}
    {/each}
    <p class="reader-note word-status" role="status">{status}{#if $step.is === 'rest' && !status}<span class="visually-hidden">Answered.</span>{/if}</p>
    {#if unanswered || ($step.is === 'failed' && !$turns.length)}
      <button class="word-again" onclick={() => void again(unanswered?.at)}>Ask again</button>
    {/if}
    {#if isIdle && $turns[0]?.answer}
      <form class="explain-more" onsubmit={(e) => void ask(e)}>
        <input class="reader-search" aria-label="Your question" placeholder="Ask more about this" autocomplete="off" enterkeyhint="send" maxlength="500" bind:value={words} />
        <button class="reader-strong" type="submit" disabled={!words.trim()}>Ask</button>
      </form>
      <p class="word-source">Answered by Google’s Gemini from what you have read so far. It can be wrong.</p>
    {/if}
  </div>
</Sheet>
