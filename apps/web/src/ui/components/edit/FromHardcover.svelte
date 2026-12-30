<script lang="ts">
  /** What Hardcover has of the book beside what the sheet has. The reader ticks what the sheet takes; Save stores it. */
  import { onMount, tick, untrack } from 'svelte';
  import type { Details, Hardcover, Match } from '../../../app/hardcover';
  import type { BookForEdit } from '../../../app/services';
  import { choicesOf, type Choice, type EditForm } from '../../editForm';
  import { editionText, whyOf } from '../../hardcoverText';
  import Connect from '../hardcover/Connect.svelte';
  import MatchBook from '../hardcover/MatchBook.svelte';

  let {
    hardcover,
    bookId,
    book,
    form,
    seconds,
    details = $bindable(),
    onUse,
    onBack,
  }: {
    hardcover: Hardcover;
    bookId: string;
    book: BookForEdit;
    form: EditForm;
    /** Of an audiobook. */
    seconds?: number;
    /** What Hardcover answered. */
    details: Details | null;
    onUse: (fields: Array<Choice['field']>, details: Details) => void;
    onBack: () => void;
  } = $props();
  const { account, links } = $derived(hardcover);
  const match = $derived(hardcover.stateOf($links[bookId], undefined).match);

  let changing = $state(false);
  let failed = $state('');
  let busy = $state(false);
  let left = $state<Array<Choice['field']>>([]);
  let body = $state<HTMLElement | null>(null);
  const choices = $derived(details ? choicesOf(form, book, details) : []);
  const taken = $derived(choices.map((c) => c.field).filter((f) => !left.includes(f)));

  /** What was tapped is gone, and the focus with it. */
  async function focusLead(): Promise<void> {
    await tick();
    if (!document.activeElement || document.activeElement === document.body) body?.querySelector<HTMLElement>('.hc-lead, .hc-match button')?.focus();
  }

  async function ask(): Promise<void> {
    if (busy) return;
    busy = true;
    failed = '';
    details = null;
    left = [];
    try {
      await hardcover.learn(bookId, true);
      details = hardcover.stateOf($links[bookId], undefined).details;
    } catch (e) {
      failed = whyOf(e);
    } finally {
      busy = false;
    }
    void focusLead();
  }

  async function choose(m: Match): Promise<void> {
    failed = '';
    try {
      await hardcover.choose(bookId, m);
    } catch (e) {
      failed = whyOf(e);
      return;
    }
    changing = false;
    void ask();
  }

  onMount(() => void focusLead());
  // Also after connecting here.
  $effect(() => {
    if ($account) untrack(() => void (match && !details && ask()));
  });
</script>

<div class="hc edit-hc" bind:this={body}>
  {#if !$account}
    <p class="hc-lead" tabindex="-1">Connect your Hardcover account to get this book's details from there.</p>
    <Connect {hardcover} />
    <div class="edit-actions"><button type="button" onclick={onBack}>Back</button></div>
  {:else if changing || !match}
    <p class="hc-lead" tabindex="-1">Which book on Hardcover is this?</p>
    <MatchBook
      {hardcover}
      words={[form.title, form.author].filter(Boolean).join(' ')}
      isAudio={!book.ebook}
      {seconds}
      matched={match}
      onChoose={(m) => void choose(m)}
      onBack={match ? () => ((changing = false), void focusLead()) : onBack}
    />
  {:else}
    <div class="hc-match">
      <span class="hc-picture">{#if match.imageUrl}<img src={match.imageUrl} alt="" referrerpolicy="no-referrer" />{/if}</span>
      <span class="hc-text">{match.title}<small>{editionText(match.edition)}</small></span>
      <button type="button" aria-label="Change match" disabled={busy} onclick={() => ((changing = true), void focusLead())}>Change</button>
    </div>
    <p class="notice" role="status">
      {#if busy}Asking Hardcover…{:else if details && choices.length === 0}Bard already shows everything Hardcover has.{/if}
    </p>
    {#if choices.length > 0}
      <fieldset class="hc-choices">
        <legend>Tick what Bard should take</legend>
        {#each choices as c (c.field)}
          <label class="hc-choice">
            <input
              type="checkbox"
              checked={!left.includes(c.field)}
              onchange={(e) => (left = e.currentTarget.checked ? left.filter((f) => f !== c.field) : [...left, c.field])}
            />
            <span class="hc-text">
              <small>{c.label}</small>
              <span class="hc-there">{c.there}</span>
              <small class="hc-here">{c.here ? `Now: ${c.here}` : 'Now empty'}</small>
            </span>
          </label>
        {/each}
      </fieldset>
      <p class="edit-note">Covers from Hardcover are under Change cover.</p>
    {/if}
    <div class="edit-actions">
      <button type="button" onclick={onBack}>Back</button>
      {#if choices.length > 0}
        <button type="button" class="edit-save" disabled={taken.length === 0} onclick={() => onUse(taken, details!)}>Use {taken.length} of {choices.length}</button>
      {:else if failed}
        <button type="button" onclick={() => void ask()}>Try again</button>
      {/if}
    </div>
  {/if}
  {#if failed}<p class="notice error" role="alert">{failed}</p>{/if}
</div>
