<script lang="ts">
  /** Plan 5: a book's reading status, here and on Hardcover, once at the app root like the edit sheet. */
  import { onMount, tick, untrack } from 'svelte';
  import { get } from 'svelte/store';
  import { READ, READING, type Hardcover, type Match, type Shelf, type Status } from '../../../app/hardcover';
  import { isEbook } from '../../../core/types';
  import { dayText, editionText, percent, STATUSES, statusName, WHY, whyOf } from '../../hardcoverText';
  import { historyStep } from '../../historyStep';
  import { bookTotalMs } from '../../libraryView';
  import { returnFocus } from '../../returnFocus';
  import { indexEntries, library, countedProgress, statusOf } from '../../stores/app';
  import Sheet from '../Sheet.svelte';
  import BookDetails from './BookDetails.svelte';
  import Connect from './Connect.svelte';
  import MatchBook from './MatchBook.svelte';

  let { hardcover, bookId, proposed }: { hardcover: Hardcover; bookId: string; proposed?: Status } = $props();
  const { account, links, problems, signedOut } = $derived(hardcover);

  const book = $derived($library.books[bookId]);
  const entry = $derived($indexEntries[bookId]);
  const now = $derived(hardcover.stateOf($links[bookId], $countedProgress[bookId]));

  let changing = $state(false);
  let status = $state<Status | null>(null);
  let startedOn = $state('');
  let finishedOn = $state('');
  let alsoThere = $state(true);
  let busy = $state(false);
  let said = $state('');
  let failed = $state('');
  /** What the reader chose here: what Hardcover answers later doesn't replace it. */
  let typed = { status: false, startedOn: false, finishedOn: false };
  /** What Hardcover has. Null: nothing, or it isn't known. */
  let there: Shelf | null = null;
  let guessed: NonNullable<Shelf['guessed']> = [];
  /** The status the question was about, until something is saved. */
  let suggested = untrack(() => proposed);

  function fill(): void {
    if (!typed.status) status = suggested ?? now.shelf?.status ?? there?.status ?? null;
    setDays();
  }
  /** The days that are known of this reading. For the others the day it happened is mostly today. */
  function setDays(): void {
    const known = there ?? now.shelf;
    // A book that is read again was not begun when it was read before.
    const fits = known && (status === READ || known.status !== READ) ? known : null;
    // Bard may have guessed them before, and a stored guess is still a guess.
    guessed = (fits?.guessed ?? []).filter((day) => !typed[day]);
    if (!typed.startedOn) startedOn = fits?.startedOn ?? (status === READING ? guess('startedOn') : '');
    if (!typed.finishedOn) finishedOn = fits?.finishedOn ?? (status === READ ? guess('finishedOn') : '');
  }
  function guess(day: 'startedOn' | 'finishedOn'): string {
    if (!guessed.includes(day)) guessed.push(day);
    return dayText();
  }

  async function look(): Promise<void> {
    typed = { status: false, startedOn: false, finishedOn: false };
    there = null;
    fill();
    if (!now.match || !get(account)) return;
    void hardcover.learn(bookId).catch(() => {}); // the button says what is wrong
    try {
      there = await hardcover.look(bookId);
      fill();
    } catch {
      // What was known of it shows. Saving says what is wrong.
    }
  }

  onMount(() => {
    return historyStep('statusSheet', close);
  });

  // Also after connecting here.
  $effect(() => {
    void $account;
    untrack(() => void look());
  });

  $effect(() => {
    if (!book) close();
  });

  function close(): void {
    statusOf.set(null);
    void returnFocus();
  }

  function noteDay(day: 'startedOn' | 'finishedOn'): void {
    typed[day] = true;
    guessed = guessed.filter((g) => g !== day);
  }

  let body = $state<HTMLElement | null>(null);
  /** What was tapped is gone, and the focus with it. */
  async function focusOn(selector: string): Promise<void> {
    await tick();
    if (!document.activeElement || document.activeElement === document.body) body?.querySelector<HTMLElement>(selector)?.focus();
  }

  async function act(job: () => Promise<string>): Promise<void> {
    const had = document.activeElement;
    busy = true;
    said = failed = '';
    try {
      said = await job();
    } catch (e) {
      failed = whyOf(e);
    } finally {
      busy = false;
      // Being disabled took the focus from it.
      await tick();
      if (document.activeElement === document.body && had instanceof HTMLElement && had.isConnected) had.focus();
    }
  }

  const choose = (match: Match): Promise<void> =>
    act(async () => {
      await hardcover.choose(bookId, match);
      changing = false;
      void look();
      void focusOn('.hc-match button');
      return '';
    });

  function save(e: SubmitEvent): void {
    e.preventDefault();
    const chosen = status;
    if (chosen === null) return;
    if (chosen === READ && startedOn && finishedOn && startedOn > finishedOn) {
      failed = 'The book was finished before it was started. Check the days.';
      return;
    }
    const shelf: Shelf = {
      status: chosen,
      ...((chosen === READING || chosen === READ) && startedOn ? { startedOn } : {}),
      ...(chosen === READ && finishedOn ? { finishedOn } : {}),
      ...(guessed.length > 0 ? { guessed: [...guessed] } : {}),
    };
    void act(async () => {
      const result = await hardcover.setStatus(bookId, shelf, alsoThere && !!$account);
      suggested = undefined;
      if (result !== 'later') void look();
      if (result === 'here') return 'Saved in Bard.';
      return result === 'sent' ? 'Saved in Bard and on Hardcover.' : 'Saved in Bard. Hardcover gets it as soon as it answers.';
    });
  }

  const send = (): Promise<void> =>
    act(async () => {
      const result = await hardcover.sendNow(bookId);
      return SENT[result];
    });

  const SENT = {
    sent: 'Your progress is on Hardcover.',
    behind: 'Hardcover is further on already.',
    elsewhere: "This book isn't marked as Reading on Hardcover. Save that status there first.",
    'no-length': "Hardcover doesn't know how long this version is. Choose another version.",
    nothing: "Bard doesn't know yet how far you are. Open the book first.",
  };

  const title = $derived(changing || (book && $account && !now.match) ? 'Find on Hardcover' : 'Reading status');
</script>

<Sheet open side {title} onClose={close}>
  {#if book}
    <div class="hc" bind:this={body}>
      {#if !$account}
        <p class="hc-lead">{$signedOut ? 'Hardcover ended the connection. Connect again to go on.' : 'Connect your Hardcover account to keep its reading status and progress up to date from Bard.'}</p>
        <Connect {hardcover} />
      {/if}
      {#if $account && (changing || !now.match)}
        <MatchBook
          {hardcover}
          words={[book.title, entry?.meta.author ?? ''].filter(Boolean).join(' ')}
          isAudio={!isEbook(book)}
          seconds={isEbook(book) ? undefined : bookTotalMs({ index: $indexEntries }, bookId) / 1000 || undefined}
          matched={now.match}
          onChoose={(m) => void choose(m)}
          onBack={now.match ? () => ((changing = false), void focusOn('.hc-match button')) : undefined}
        />
      {:else if now.match}
        <div class="hc-match">
          <span class="hc-picture">{#if now.match.imageUrl}<img src={now.match.imageUrl} alt="" referrerpolicy="no-referrer" />{/if}</span>
          <span class="hc-text">
            {#if now.match.slug}<a href={`https://hardcover.app/books/${now.match.slug}`} target="_blank" rel="noopener noreferrer">{now.match.title}</a>{:else}{now.match.title}{/if}
            <small>{editionText(now.match.edition)}</small>
          </span>
          <button aria-label="Change match" disabled={!$account} onclick={() => ((changing = true), void focusOn('input[type=search]'))}>Change</button>
        </div>

        <form onsubmit={save} oninput={() => (said = failed = '')} autocomplete="off">
          <fieldset disabled={busy}>
            <legend class="visually-hidden">Status</legend>
            <div class="hc-statuses">
              {#each STATUSES as s (s.status)}
                <label class="hc-status">
                  <input type="radio" name="hc-status" value={s.status} checked={status === s.status} onchange={() => ((status = s.status), (typed.status = true), setDays())} />
                  <span>{s.name}</span>
                </label>
              {/each}
            </div>
            {#if status === READING || status === READ}
              <div class="hc-days">
                <label>Started<input type="date" max={dayText()} bind:value={startedOn} oninput={() => noteDay('startedOn')} /></label>
                {#if status === READ}<label>Finished<input type="date" max={dayText()} bind:value={finishedOn} oninput={() => noteDay('finishedOn')} /></label>{/if}
              </div>
            {/if}
            {#if $account}
              <label class="set-check"><input type="checkbox" bind:checked={alsoThere} /><span>Update Hardcover too</span></label>
            {/if}
            <button type="submit" class="hc-main" disabled={status === null}>Save</button>
          </fieldset>
        </form>

        {#if $account}
          <section class="hc-progress" aria-label="Progress">
            <p class="set-note">
              {now.waits ? 'The status still waits to be sent. ' : now.there ? `On Hardcover: ${statusName(now.there)}. ` : 'Not on your Hardcover shelf yet. '}
              {now.there === READING && now.sent !== null ? `Progress sent: ${percent(now.sent)}.` : ''}
            </p>
            <label class="set-check">
              <input type="checkbox" checked={now.sending} onchange={(e) => void hardcover.setSending(bookId, e.currentTarget.checked)} />
              <span>Send my progress while I read it</span>
            </label>
            <div class="hc-actions">
              <button disabled={busy || !$countedProgress[bookId]} onclick={() => void send()}>Send progress now</button>
              <button disabled={busy} onclick={() => void act(async () => (await hardcover.removeMatch(bookId), ''))}>Remove match</button>
            </div>
          </section>
        {/if}
      {/if}
      {#if now.match && !changing && (now.details || $account)}
        <section class="hc-progress" aria-label="From Hardcover">
          {#if now.details}<BookDetails details={now.details} />{/if}
          {#if $account}<button disabled={busy} onclick={() => void act(async () => (await hardcover.learn(bookId, true), 'The details are up to date.'))}>Update details</button>{/if}
        </section>
      {/if}
      <p class="notice" role="status">{said}</p>
      {#if failed || $problems[bookId]}<p class="notice error" role="alert">{failed || WHY[$problems[bookId]!]}</p>{/if}
    </div>
  {/if}
</Sheet>
