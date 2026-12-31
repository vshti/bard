<script lang="ts">
  /** Plan 8: what a sentence means and how the story got there, where the story was, or what an earlier book told; and more questions about it. */
  import { tick } from 'svelte';
  import { readable } from 'svelte/store';
  import { isSmall, providerOf, type Explaining, type ExplainStep, type ExplainWhy, type Provider, type Turn } from '../../app/explain';
  import { endOfDay } from '../../core/explain/gemini';

  let {
    explaining,
    isMissing = false,
    kind = 'sentence',
  }: {
    /** Null: on its way. */
    explaining: Explaining | null;
    /** The text of the page can't be read. */
    isMissing?: boolean;
    /** Known before `explaining` is there. */
    kind?: 'sentence' | 'recap' | 'story';
  } = $props();
  const isRecap = $derived(kind !== 'sentence');
  const heads = $derived({ sentence: { how: 'How it came to this', open: 'Not told yet' }, recap: { how: 'The story so far', open: 'Not told yet' }, story: { how: 'What happened', open: 'Left open' } }[kind]);

  const NONE = readable<Turn[]>([]);
  const READING = readable<ExplainStep>({ is: 'reading' });
  const turns = $derived(explaining?.turns ?? NONE);
  const step = $derived(explaining?.step ?? READING);
  const NAMES: Record<Provider, { it: string; from: string }> = { gemini: { it: 'Gemini', from: 'Google' }, claude: { it: 'Claude', from: 'Anthropic' } };
  const who = $derived(NAMES['who' in $step ? $step.who : 'gemini']);
  /** Whose answers are here, which is not always who is asked now. */
  const answeredBy = $derived([...new Set($turns.flatMap((t) => (t.answer ? [t.model ? providerOf(t.model) : 'gemini'] : [])))].map((p) => `${NAMES[p].from}’s ${NAMES[p].it}`).join(' and '));

  const hour = (): string => new Date(endOfDay(Date.now())).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const WHY: Record<ExplainWhy, () => string> = {
    key: () => `${who.from} doesn’t accept your ${who.it} key. You can add another one in Settings.`,
    'used-up': () => `Today’s free questions are used up. This one is kept: ask again after ${hour()}.`,
    credit: () => 'Claude didn’t take the question. Most often that means your API credit is used up, or a spending limit is reached: the Claude Console shows it. This question is kept.',
    blocked: () => `${who.it} gives no answer about this ${isRecap ? 'story' : 'passage'}. That can happen with violent scenes, or when an answer comes too close to the book’s own words.`,
    busy: () => `${who.it} is busy. Try again in a minute.`,
    offline: () => `${who.from} didn’t answer. Try again with a connection.`,
    place: () => 'Google doesn’t offer Gemini’s free plan where you are.',
    odd: () => `${who.it}’s answer was of no use. Try again.`,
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
      case 'asking': return `Asking ${who.it}…`;
      case 'waiting': return `${who.from} wants a short break between questions…`;
      case 'failed': return WHY[$step.why]();
      default: return unanswered ? (unanswered.question ? `“${unanswered.question}” has no answer yet.` : isRecap ? (kind === 'story' ? 'There is no answer yet.' : 'There is no recap yet.') : 'This sentence has no answer yet.') : '';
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

<div class="explain" tabindex="-1" bind:this={sheet}>
  {#if explaining && !isRecap}<blockquote class="explain-sentence">{explaining.sentence}</blockquote>{/if}
  {#each $turns as turn (turn.at)}
    {#if turn.question !== null}
      {#if turn === latest}<h3 class="explain-asked" tabindex="-1" bind:this={last}>{turn.question}</h3>{:else}<h3 class="explain-asked">{turn.question}</h3>{/if}
    {/if}
    {#if turn.answer}
      <p class={turn.question === null ? 'explain-first' : ''}>{turn.answer.text}</p>
      {#if turn.answer.how}
        <h3 class="reader-group">{heads.how}</h3>
        <ol class="explain-how">
          {#each turn.answer.how as { where, text }, i (i)}<li>{#if where}<b>{where}</b>{/if}{text}</li>{/each}
        </ol>
      {/if}
      {#if turn.answer.matters}<h3 class="reader-group">Why it matters</h3><p>{turn.answer.matters}</p>{/if}
      {#if turn.answer.people}
        <h3 class="reader-group">Who is who</h3>
        <ul class="explain-how">
          {#each turn.answer.people as { name, text }, i (i)}<li><b>{name}</b>{text}</li>{/each}
        </ul>
      {/if}
      {#if turn.answer.open}<h3 class="reader-group">{heads.open}</h3><p>{turn.answer.open}</p>{/if}
      {#if turn.isThin}<p class="word-source">Bard has no notes on part of the story, so this may miss something.</p>{/if}
      {#if turn.model && isSmall(turn.model)}<p class="word-source">From {NAMES[providerOf(turn.model)].it}’s smaller model: the larger one {providerOf(turn.model) === 'gemini' ? 'was busy, or used up for today' : 'was busy, or gave no answer'}.</p>{/if}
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
    <p class="word-source">Answered by {answeredBy} from {kind === 'story' ? 'the text of this book' : 'what you have read so far'}. It can be wrong.</p>
  {/if}
</div>
