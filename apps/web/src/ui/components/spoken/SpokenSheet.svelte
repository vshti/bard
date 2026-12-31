<script lang="ts">
  /** Windows app: whether a book is written down, how far that is, and what it is good for. */
  import { onMount } from 'svelte';
  import type { Writer } from '../../../app/spoken';
  import { historyStep } from '../../historyStep';
  import { bookTotalMs } from '../../libraryView';
  import { returnFocus } from '../../returnFocus';
  import { failedText, leftText, percent, STUCK, WAITS } from '../../spokenText';
  import { formatBytes, getAppContext, indexEntries, library, spokenOf } from '../../stores/app';
  import Sheet from '../Sheet.svelte';

  let { writer, bookId }: { writer: Writer; bookId: string } = $props();
  const { step, queue, failed, model } = $derived(writer);
  const spoken = getAppContext()!.spoken;
  const { books } = spoken;

  const book = $derived($library.books[bookId]);
  /** Null: not looked up yet, or nothing is written. */
  let written = $state<{ whole: boolean } | null>(null);
  let looked = $state(false);
  const isWriting = $derived($step.is === 'writing' && $step.bookId === bookId);
  const isAsked = $derived($queue.includes(bookId) || isWriting);
  const has = $derived($books.has(bookId));
  $effect(() => {
    void isAsked;
    void has;
    spoken.textOf(bookId).catch(() => null).then((it) => {
      written = it;
      looked = true;
    });
  });

  /** About forty times as fast as listening on a new PC, and a third of that on an old one. */
  const minutes = $derived(Math.round(bookTotalMs({ index: $indexEntries }, bookId) / 60_000));
  const takes = $derived(minutes < 1 ? '' : ` This book takes about ${Math.max(1, Math.round(minutes / 40))} to ${Math.max(2, Math.round(minutes / 13))} minutes.`);

  let problem = $state('');
  let isSure = $state(false);
  async function act(job: Promise<void>, otherwise: string): Promise<void> {
    problem = '';
    isSure = false;
    await job.catch(() => (problem = otherwise));
  }

  onMount(() => historyStep('spokenSheet', close));
  $effect(() => {
    if (!book) close();
  });
  function close(): void {
    spokenOf.set(null);
    void returnFocus();
  }
</script>

<Sheet open title="Text of this audiobook" onClose={close}>
  <div class="spoken-sheet">
    {#if written?.whole && !isAsked}
      <p>This book is written down. On all your devices, the player now has “Just said”: read what was said, search for a line and jump to it, or have it explained.</p>
      <p class="sheet-note">Speech recognition made this text, so invented names can be misspelt.</p>
      {#if isSure}
        <p>Delete the text on all devices? The audiobook itself stays.</p>
        <div class="spoken-ways">
          <button onclick={() => (isSure = false)}>Keep it</button>
          <button onclick={() => void act(writer.forget(bookId), "Bard couldn't reach Google Drive. Try again with a connection.")}>Delete</button>
        </div>
      {:else}
        <div class="spoken-ways"><button onclick={() => (isSure = true)}>Delete the text</button></div>
      {/if}
    {:else if isAsked}
      <p role="status">
        {#if $step.is === 'model'}Loading what Bard needs for listening, once: {percent($step.part)} of {formatBytes($model?.bytes ?? 0)}
        {:else if $step.is === 'waiting'}{WAITS[$step.why]}
        {:else if $step.is === 'stuck'}{STUCK}
        {:else if isWriting && $step.is === 'writing'}Writing down the text: {percent($step.part)}{$step.leftMs === null ? '' : `, ${leftText($step.leftMs)}`}
        {:else}This book is next in line.{/if}
      </p>
      {#if $step.is === 'model' || isWriting}<progress max="1" value={$step.is === 'model' || $step.is === 'writing' ? $step.part : 0} aria-label="How far it is"></progress>{/if}
      <p class="sheet-note">You can go on using Bard and this PC. If you quit Bard, it goes on the next time.</p>
      <div class="spoken-ways">
        {#if $step.is === 'stuck' || $step.is === 'waiting'}<button onclick={() => writer.again()}>Try now</button>{/if}
        <button onclick={() => void act(writer.drop(bookId), '')}>Stop</button>
      </div>
    {:else if looked}
      <p>Bard listens to this book once, on this PC, and writes down what is said. Then you can read what was just said, search for a spoken line, and have it explained, on all your devices.</p>
      {#if $failed[bookId]}<p class="notice error" role="alert">{failedText($failed[bookId]!)}</p>{/if}
      <p class="sheet-note">
        It costs nothing, and the book is sent to nobody.{takes}{$model?.isHere === false ? ` The first time, Bard loads ${formatBytes($model.bytes)} for it.` : ''}
      </p>
      <div class="spoken-ways">
        <button class="primary" onclick={() => void act(writer.add(bookId), '')}>{written ? 'Go on writing' : 'Write down the text'}</button>
      </div>
    {/if}
    {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
  </div>
</Sheet>
