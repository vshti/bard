<script lang="ts">
  /** Plan 5: a book's reading status, here and on Hardcover, once at the app root like the edit sheet. */
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { READ, READING, type Hardcover, type Match, type Shelf, type Status } from '../../../app/hardcover';
  import { isEbook } from '../../../core/types';
  import { dayText, editionText, percent, STATUSES, statusName, WHY, whyOf } from '../../hardcoverText';
  import { historyStep } from '../../historyStep';
  import { bookTotalMs } from '../../libraryView';
  import { returnFocus } from '../../returnFocus';
  import { indexEntries, library, progressByBook, statusOf } from '../../stores/app';
  import Sheet from '../Sheet.svelte';
  import Connect from './Connect.svelte';
  import MatchBook from './MatchBook.svelte';

  let { hardcover, bookId, proposed }: { hardcover: Hardcover; bookId: string; proposed?: Status } = $props();
  const { account, links, problems, signedOut } = $derived(hardcover);

  const book = $derived($library.books[bookId]);
  const entry = $derived($indexEntries[bookId]);
  const now = $derived(hardcover.stateOf($links[bookId], $progressByBook[bookId]));

  let changing = $state(false);
  let status = $state<Status | null>(null);
  let startedOn = $state('');
  let finishedOn = $state('');
  let alsoThere = $state(true);
  let busy = $state(false);
  let said = $state('');
  let failed = $state('');
  /** The reader chose something here: what Hardcover answers later doesn't replace it. */
  let touched = false;

  function fill(shelf: Shelf | null): void {
    status = proposed ?? now.shelf?.status ?? shelf?.status ?? null;
    startedOn = shelf?.startedOn ?? now.shelf?.startedOn ?? '';
    finishedOn = shelf?.finishedOn ?? now.shelf?.finishedOn ?? '';
    setDays();
  }
  /** The day it happened is mostly today. */
  function setDays(): void {
    if (status === READING && !startedOn) startedOn = dayText();
    if (status === READ && !finishedOn) finishedOn = dayText();
  }

  async function look(): Promise<void> {
    fill(null);
    if (!now.match || !get(account)) return;
    try {
      const shelf = await hardcover.look(bookId);
      if (!touched) fill(shelf);
    } catch {
      // What was known of it shows. Saving says what is wrong.
    }
  }

  onMount(() => {
    void look();
    return historyStep('statusSheet', close);
  });

  $effect(() => {
    if (!book) close();
  });

  function close(): void {
    statusOf.set(null);
    void returnFocus();
  }

  async function act(job: () => Promise<string>): Promise<void> {
    busy = true;
    said = failed = '';
    try {
      said = await job();
    } catch (e) {
      failed = whyOf(e);
    } finally {
      busy = false;
    }
  }

  const choose = (match: Match): Promise<void> =>
    act(async () => {
      await hardcover.choose(bookId, match);
      changing = false;
      touched = false;
      void look();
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
    };
    void act(async () => {
      const result = await hardcover.setStatus(bookId, shelf, alsoThere && !!$account);
      touched = false;
      if (result === 'here') return 'Saved in Bard.';
      return result === 'sent' ? 'Saved in Bard and on Hardcover.' : 'Saved in Bard. Hardcover gets it as soon as it answers.';
    });
  }

  const send = (): Promise<void> =>
    act(async () => {
      const result = await hardcover.sendNow(bookId);
      if (result === 'elsewhere') throw new Error('elsewhere');
      return result === 'no-length' ? "Hardcover doesn't know how long this version is. Choose another version." : 'Your progress is on Hardcover.';
    }).then(() => {
      if (failed && now.there !== READING) failed = 'You are not reading this book on Hardcover. Save the status Reading there first.';
    });

  const title = $derived(changing || (book && $account && !now.match) ? 'Find on Hardcover' : 'Reading status');
</script>

<Sheet open {title} onClose={close}>
  {#if book}
    <div class="hc">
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
          onBack={now.match ? () => (changing = false) : undefined}
        />
      {:else if now.match}
        <div class="hc-match">
          <span class="hc-picture">{#if now.match.imageUrl}<img src={now.match.imageUrl} alt="" referrerpolicy="no-referrer" />{/if}</span>
          <span class="hc-text">
            {#if now.match.slug}<a href={`https://hardcover.app/books/${now.match.slug}`} target="_blank" rel="noopener noreferrer">{now.match.title}</a>{:else}{now.match.title}{/if}
            <small>{editionText(now.match.edition)}</small>
          </span>
          <button aria-label="Change match" disabled={!$account} onclick={() => (changing = true)}>Change</button>
        </div>

        <form onsubmit={save} oninput={() => ((touched = true), (said = failed = ''))} autocomplete="off">
          <fieldset disabled={busy}>
            <legend class="visually-hidden">Status</legend>
            <div class="hc-statuses">
              {#each STATUSES as s (s.status)}
                <label class="hc-status">
                  <input type="radio" name="hc-status" value={s.status} checked={status === s.status} onchange={() => ((status = s.status), setDays())} />
                  <span>{s.name}</span>
                </label>
              {/each}
            </div>
            {#if status === READING || status === READ}
              <div class="hc-days">
                <label>Started<input type="date" max={dayText()} bind:value={startedOn} /></label>
                {#if status === READ}<label>Finished<input type="date" max={dayText()} bind:value={finishedOn} /></label>{/if}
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
              <button disabled={busy || !$progressByBook[bookId]} onclick={() => void send()}>Send progress now</button>
              <button disabled={busy} onclick={() => void act(async () => (await hardcover.removeMatch(bookId), ''))}>Remove match</button>
            </div>
          </section>
        {/if}
      {/if}
      <p class="notice" role="status">{said}</p>
      {#if failed || $problems[bookId]}<p class="notice error" role="alert">{failed || WHY[$problems[bookId]!]}</p>{/if}
    </div>
  {/if}
</Sheet>
