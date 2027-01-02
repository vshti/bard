<script lang="ts">
  /** The apps for Windows and Android: whether a book is written down, how far that is, and what it is good for. */
  import type { Helper, Writer } from '../../../app/spoken';
  import { EbookError, type EbookTrouble } from '../../../core/spoken/ebook';
  import { bookTotalMs } from '../../libraryView';
  import { failedText, leftText, percent, STUCK, WAITS } from '../../spokenText';
  import { formatBytes, getAppContext, indexEntries, library } from '../../stores/app';
  import Sheet from '../Sheet.svelte';
  import FoundChapters from './FoundChapters.svelte';

  let { writer, bookId, close }: { writer: Writer; bookId: string; close: () => void } = $props();
  const here = $derived(writer.isMobile ? 'this device' : 'this PC');
  const { step, queue, failed, ears, strangers } = $derived(writer);
  const { spoken, spokenAsks } = getAppContext()!;
  const { books } = spoken;

  const book = $derived($library.books[bookId]);
  /** Null: not looked up yet, or nothing is written. */
  let written = $state<{ whole: boolean; mended: boolean } | null>(null);
  /** The ebook that helps. */
  let helper = $state<Helper | null>(null);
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
    void learnHelper();
  });
  const learnHelper = async (): Promise<void> => void (helper = await writer.helperOf(bookId));

  /** Parakeet was here before there was a choice. */
  const better = $derived($ears?.card && !$ears.isChosen && $ears.now.name !== 'card' ? $ears.ears.find((e) => e.name === 'card') : undefined);

  const NO_EBOOK: Record<EbookTrouble, string> = {
    protected: 'This ebook has a copy protection, so Bard can’t read it.',
    damaged: 'Bard can’t read this file. It needs an ebook of the kind EPUB.',
    other: 'This seems to be the ebook of another book: its words are not what is said here.',
  };
  let picker = $state<HTMLInputElement>();
  let isReading = $state(false);
  let isMended = $state(false);
  async function give(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = ''; // the same one can be chosen again
    if (!file || isReading) return;
    problem = '';
    isMended = false;
    isReading = true;
    try {
      await writer.giveEbook(bookId, file);
      await learnHelper();
      written = await spoken.textOf(bookId).catch(() => written);
      isMended = !!written?.mended && !!written.whole;
    } catch (err) {
      problem = err instanceof EbookError ? NO_EBOOK[err.why] : 'That didn’t work. Try again.';
    } finally {
      isReading = false;
    }
  }

  /** About forty times as fast as listening on a new PC, and a third of that on an old one. */
  const minutes = $derived(Math.round(bookTotalMs({ index: $indexEntries }, bookId) / 60_000));
  /** A new phone is nearly as fast as a PC, one of a few years ago isn't. */
  const pace = $derived(writer.isMobile ? [30, 8] : [40, 13]) as [number, number];
  const takes = $derived(minutes < 1 ? '' : ` This book takes about ${Math.max(1, Math.round(minutes / pace[0]))} to ${Math.max(2, Math.round(minutes / pace[1]))} minutes.`);

  let problem = $state('');
  let isSure = $state(false);
  async function act(job: Promise<void>, otherwise: string): Promise<void> {
    problem = '';
    isSure = false;
    await job.catch(() => (problem = otherwise));
  }

  $effect(() => {
    if (!book) close();
  });
</script>

{#snippet ebook(why: string)}
  <div class="spoken-ebook">
    <input type="file" hidden accept=".epub,application/epub+zip" aria-label="Ebook of this audiobook" bind:this={picker} onchange={(e) => void give(e.currentTarget)} />
    {#if isReading}<p role="status">Reading the ebook…</p>
    {:else if helper}
      <p role="status">{$strangers.has(bookId) ? `“${helper.name}” seems to be the ebook of another book, so Bard doesn’t use it.` : helper.isOwn ? `Bard takes the names and the spelling from “${helper.name}” in your library.` : `Bard takes the names and the spelling from “${helper.name}”.`}</p>
      <div class="spoken-ways">
        <button onclick={() => picker?.click()}>Choose another ebook</button>
        {#if !helper.isOwn}<button onclick={() => void act(writer.dropEbook(bookId).then(learnHelper), '')}>Remove</button>{/if}
      </div>
    {:else}
      <p>{why}</p>
      <div class="spoken-ways"><button onclick={() => picker?.click()}>Add the ebook</button></div>
    {/if}
    {#if isReading || !helper?.isOwn}<p class="sheet-note">The ebook stays on {here}. It isn’t put into Google Drive.</p>{/if}
  </div>
{/snippet}

<Sheet open title="Text of this audiobook" onClose={close}>
  <div class="spoken-sheet">
    {#if written?.whole && !isAsked}
      <p>This book is written down. On all your devices, the player now has “Just said”: read what was said, search for a line and jump to it, or have it explained.</p>
      {#if written.mended}<p role="status">{isMended ? 'Done: names and spelling now come from the ebook.' : 'Names and spelling come from the ebook.'} What the audiobook says in other words stays as Bard heard it.</p>
      {:else}{@render ebook('Speech recognition made this text, so invented names can be misspelt. With the ebook, Bard corrects it.')}{/if}
      <FoundChapters {bookId} />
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
        {#if $step.is === 'model'}Loading what Bard needs for listening, once: {percent($step.part)} of {formatBytes($ears?.now.bytes ?? 0)}
        {:else if $step.is === 'waiting'}{WAITS[$step.why]}
        {:else if $step.is === 'stuck'}{STUCK}
        {:else if isWriting && $step.is === 'writing'}Writing down the text: {percent($step.part)}{$step.leftMs === null ? '' : `, ${leftText($step.leftMs)}`}
        {:else}This book is next in line.{/if}
      </p>
      {#if $step.is === 'model' || isWriting}<progress max="1" value={$step.is === 'model' || $step.is === 'writing' ? $step.part : 0} aria-label="How far it is"></progress>{/if}
      {@render ebook('Do you have the ebook too? With it, Bard spells the names right.')}
      <p class="sheet-note">{writer.isMobile ? 'You can use other apps meanwhile, and the screen can be off. It needs some battery, so it is best while charging. Open Bard once it is done, so that your other devices get the text, too.' : 'You can go on using Bard and this PC. If you quit Bard, it goes on the next time.'}</p>
      <div class="spoken-ways">
        {#if $step.is === 'stuck' || $step.is === 'waiting'}<button onclick={() => writer.again()}>Try now</button>{/if}
        <button onclick={() => void act(writer.drop(bookId), '')}>Stop</button>
      </div>
    {:else if looked}
      <p>Bard listens to this book once, on {here}, and writes down what is said. Then you can read what was just said, search for a spoken line, and have it explained, on all your devices.</p>
      {@render ebook('Do you have the ebook too? With it, Bard spells the names right.')}
      {#if $failed[bookId]}<p class="notice error" role="alert">{failedText($failed[bookId]!)}</p>{/if}
      <p class="sheet-note">
        It costs nothing, and the book is sent to nobody.{takes}{$ears && !$ears.now.isHere ? ` The first time, Bard loads ${formatBytes($ears.now.bytes)} for it.` : ''}
      </p>
      {#if better}
        <p>Your graphics card can do this with fewer mistakes, and faster. Bard loads {formatBytes(better.bytes)} for it, once.</p>
        <div class="spoken-ways"><button onclick={() => void writer.setEar('card')}>Use the graphics card</button></div>
      {/if}
      <div class="spoken-ways">
        <button class="primary" disabled={isReading} onclick={() => void act(writer.add(bookId), '')}>{written ? 'Go on writing' : 'Write down the text'}</button>
        {#if writer.isMobile}<button onclick={() => void spokenAsks.ask(bookId)}>Ask my PC instead</button>{/if}
      </div>
    {/if}
    {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
  </div>
</Sheet>
