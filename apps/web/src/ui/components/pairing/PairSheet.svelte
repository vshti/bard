<script lang="ts">
  /** Which ebook goes with an audiobook, or the other way round: choosing one, how far it is, and parting them again. */
  import { onMount, untrack } from 'svelte';
  import { readable } from 'svelte/store';
  import { isSameTitle } from '../../../core/spoken/ebook';
  import { isEbook, type Book } from '../../../core/types';
  import { askedText } from '../../spokenText';
  import { historyStep } from '../../historyStep';
  import { filterBooks } from '../../libraryView';
  import { returnFocus } from '../../returnFocus';
  import { downloadedIds, getAppContext, indexEntries, library, openAndShow, pairingOf, countedProgress, shownLibrary, spokenOf } from '../../stores/app';
  import CoverArt from '../CoverArt.svelte';
  import Sheet from '../Sheet.svelte';

  let { bookId }: { bookId: string } = $props();
  const ctx = getAppContext()!;
  const { pairing, spoken, spokenAsks } = ctx;
  const { all: asks } = spokenAsks;
  const { pairs } = pairing;

  /** Once they are one book, the sheet is about the ebook. */
  const start = $derived($library.books[bookId]);
  const forAudio = $derived(!!start && !isEbook(start));
  const ebookId = $derived(forAudio ? (Object.entries($pairs).find(([, p]) => p.audioId === bookId)?.[0] ?? null) : bookId);
  const pair = $derived(ebookId === null ? undefined : $pairs[ebookId]);
  const ebook = $derived($library.books[ebookId ?? '']);
  const audio = $derived($library.books[pair?.audioId ?? '']);

  /** This device can write the text itself. */
  const writer = spoken.writer;
  const isAble = writer?.isAble ?? readable(false);
  const queue = writer?.queue ?? readable<string[]>([]);
  const isHere = $derived(!!audio && $queue.includes(audio.id));
  /** The PC was asked for the text. */
  const asked = $derived($asks[audio?.id ?? '']);

  let query = $state('');
  const MOST = 40;
  const found = $derived.by((): Book[] => {
    if (!start || pair) return [];
    const taken = new Set(Object.entries($pairs).flatMap(([id, p]) => [id, p.audioId]));
    const fits = (b: Book): boolean => {
      if (b.id === bookId || taken.has(b.id) || isEbook(b) !== forAudio) return false;
      const its = $indexEntries[b.id]?.ebook;
      return !its?.locked && !its?.narrated;
    };
    const all = filterBooks({ library: $shownLibrary, index: $indexEntries, progress: $countedProgress, downloaded: $downloadedIds }, query).filter(fits);
    const same = all.filter((b) => isSameTitle(b.title, start.title));
    return [...same, ...all.filter((b) => !same.includes(b))].slice(0, MOST);
  });
  const isLikely = (b: Book): boolean => !!start && isSameTitle(b.title, start.title);
  const about = (b: Book): string => [isLikely(b) ? 'Same title' : '', $indexEntries[b.id]?.meta.author ?? ''].filter(Boolean).join(' · ');

  let problem = $state('');
  let busy = $state(false);
  async function act(job: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    problem = '';
    await job().catch(() => (problem = "Bard couldn't store that on this device. Try again."));
    busy = false;
  }
  const choose = (b: Book): Promise<void> => act(() => (forAudio ? pairing.pair(b.id, bookId) : pairing.pair(bookId, b.id)));
  const part = (): Promise<void> => act(() => pairing.part(ebookId!));

  /** Whether this was found while the sheet was open: then it says so. */
  const wasReady = untrack(() => pair?.step === 'ready');
  function open(as: 'read' | 'listen'): void {
    const book = ebook;
    close();
    if (book) void openAndShow(book, { as });
  }
  function write(): void {
    const id = audio?.id ?? null;
    const go = (): void => spokenOf.set(id);
    // This one's step of the history goes first, or it would take the next sheet with it.
    if (history.state?.pairSheet) window.addEventListener('popstate', () => setTimeout(go), { once: true });
    else go();
    pairingOf.set(null);
  }

  onMount(() => historyStep('pairSheet', close));
  $effect(() => {
    if (!start) close();
  });
  function close(): void {
    pairingOf.set(null);
    void returnFocus();
  }
</script>

<Sheet open title={forAudio && !pair ? 'Pair with an ebook' : pair ? 'Ebook and audiobook' : 'Pair with an audiobook'} onClose={close}>
  <div class="spoken-sheet pair-sheet">
    {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
    {#if pair && ebook && audio}
      <div class="pair-two">
        <CoverArt bookId={ebook.id} title={ebook.title} ebook class="row-cover" />
        <CoverArt bookId={audio.id} title={audio.title} class="row-cover" />
      </div>
      <div role="status">
        {#if pair.step === 'ready'}
          <p>{wasReady ? '' : 'Done. '}“{ebook.title}” and its audiobook are one book now. Read or listen, and switch at any time: the place goes along, and the words are marked as they are spoken.</p>
        {:else if pair.step === 'finding'}
          <p>Bard is looking for the ebook's sentences in the audiobook. This takes a moment the first time. You can close this.</p>
        {:else if pair.step === 'text'}
          <p>Bard needs the text of the audiobook first, to know when each sentence is spoken. As soon as it is written down, the two become one book by themselves, on all your devices.</p>
          {#if asked}<p>{askedText(asked)}</p>{:else if $isAble && writer?.isMobile}<p>This device can write it down itself, without a PC.</p>{:else if !$isAble}<p>Bard’s app on your Windows PC can write it down{writer?.isMobile ? '' : ', or the one on a strong Android phone'}. Once that is done, no PC is needed any more.</p>{/if}
        {:else if pair.step === 'other'}
          <p>These seem to be two different books, or two languages: what the audiobook says isn't what is in the ebook. They stay as they were.</p>
        {:else if pair.step === 'offline'}
          <p>Bard can't reach Google Drive now. It goes on when there is a connection.</p>
        {:else}
          <p>Bard couldn't read one of the two. It tries again the next time it starts.</p>
        {/if}
      </div>
      <div class="spoken-ways">
        {#if pair.step === 'ready'}
          <button class="primary" onclick={() => open('read')}>Read</button>
          <button onclick={() => open('listen')}>Listen</button>
        {:else if pair.step === 'text'}
          <button class="primary" onclick={write}>{asked || isHere ? 'How far it is' : $isAble ? 'Write down the text' : 'Ask my PC'}</button>
        {/if}
        <button disabled={busy} onclick={() => void part()}>{pair.step === 'ready' ? 'Make them two books again' : pair.step === 'other' ? 'Choose another one' : "Don't pair them"}</button>
      </div>
      {#if pair.step === 'ready'}<p class="sheet-note">Nothing in Google Drive was changed. As two books, each keeps the place where you are now.</p>{/if}
    {:else if start}
      <p>{forAudio ? 'Choose the ebook of this audiobook.' : 'Choose the audiobook of this ebook.'} They become one book that you can read and listen to, with one place for both.</p>
      <label class="visually-hidden" for="pair-search">Search books</label>
      <input id="pair-search" class="search" type="search" placeholder="Search title, author, series" bind:value={query} />
      <ul class="series-rows">
        {#each found as book (book.id)}
          <li>
            <button class="series-row" disabled={busy} onclick={() => void choose(book)}>
              <CoverArt bookId={book.id} title={book.title} ebook={isEbook(book)} class="row-cover" />
              <span class="row-text">{book.title}{#if about(book)}<small>{about(book)}</small>{/if}</span>
            </button>
          </li>
        {:else}
          <li class="notice">{query ? 'No books match.' : forAudio ? 'There is no ebook without a voice in your library.' : 'There is no audiobook in your library.'}</li>
        {/each}
      </ul>
    {/if}
  </div>
</Sheet>
