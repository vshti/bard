<script lang="ts">
  // Task 16: the other-device / conflict prompt (plan Task 16, Step 1).
  // Shown by the Player screen from the `openResult` store; "no cancel" on a
  // real conflict — the user must pick one of the recorded positions.
  // Plan 1.2 Task 13 (M2): a heading names the question; each choice says
  // where and when (time ago and the exact time), "(was offline)" for
  // listening that never reached Drive; this device's position is shown;
  // focus starts on the first choice.
  import { tick } from 'svelte';
  import { formatClock, getAppContext, NEVER_LISTENED, sortEntries, type ConflictEntry, type OpenResult } from '../stores/app';

  let {
    result,
    onResume = undefined,
    onStay = undefined,
    onResolve = undefined,
  }: {
    result: Extract<OpenResult, { kind: 'other-device' | 'conflict' }>;
    onResume?: () => void;
    onStay?: () => void;
    onResolve?: (entry: ConflictEntry) => void;
  } = $props();

  const headingId = $props.id();
  const deviceId = getAppContext()?.device?.id;

  // Newest listening session first, for both the sentence and the buttons.
  const entries = $derived(result.kind === 'conflict' ? sortEntries(result.entries) : []);

  const heading = $derived(
    result.kind === 'other-device'
      ? `Resume from ${formatClock(result.remote.bookPositionMs)}?`
      : entries.length === 1
        ? `Resume from ${formatClock(entries[0]!.bookPositionMs)}?`
        : 'Which position?',
  );

  /** This device's position: its own record, or its newest entry. */
  const localMs = $derived.by((): number | null => {
    if (result.kind === 'other-device') return result.local?.bookPositionMs ?? null;
    const mine = entries.find((e) => e.deviceId === deviceId);
    return mine ? mine.bookPositionMs : null;
  });

  function ago(iso: string): string {
    const mins = Math.round((Date.now() - Date.parse(iso)) / 60_000);
    if (!Number.isFinite(mins)) return '';
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins} ${mins === 1 ? 'minute' : 'minutes'} ago`;
    const hours = Math.round(mins / 60);
    if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
    const days = Math.round(hours / 24);
    return `${days} days ago`;
  }

  function exact(iso: string): string {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  let card = $state<HTMLElement | null>(null);

  /** Final review: the prompt is modal, so Tab cycles within it (and no sheet's trap below sees the key). */
  function trapTab(e: KeyboardEvent): void {
    if (e.key !== 'Tab' || !card) return;
    const buttons = [...card.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];
    if (buttons.length === 0) return;
    e.stopPropagation();
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = e.shiftKey ? (i <= 0 ? buttons.length - 1 : i - 1) : i === -1 || i === buttons.length - 1 ? 0 : i + 1;
    e.preventDefault();
    buttons[next]!.focus();
  }
  $effect(() => {
    void result;
    void tick().then(() => card?.querySelector<HTMLButtonElement>('.conflict-actions button')?.focus());
  });
</script>

{#snippet when(iso: string, offline: boolean | undefined)}
  <span class="conflict-when">
    {#if iso !== NEVER_LISTENED}{ago(iso)} · <time datetime={iso}>{exact(iso)}</time>{/if}{#if offline} (was offline){/if}
  </span>
{/snippet}

<div class="conflict" role="alertdialog" aria-modal="true" aria-labelledby={headingId} tabindex="-1" onkeydown={trapTab}>
  <div class="conflict-card" bind:this={card}>
    <h2 class="conflict-heading" id={headingId}>{heading}</h2>
    {#if result.kind === 'other-device'}
      <p class="conflict-text">Resume from {formatClock(result.remote.bookPositionMs)} on {result.remote.deviceName}?</p>
      <p class="conflict-sub">{@render when(result.remote.updatedAt, false)}</p>
      <p class="conflict-local">
        {localMs !== null ? `On this device: ${formatClock(localMs)}` : 'Not played on this device yet.'}
      </p>
      <div class="conflict-actions">
        <button class="conflict-primary" onclick={() => onResume?.()}>Resume there</button>
        <button onclick={() => onStay?.()}>Stay here</button>
      </div>
    {:else if entries.length === 1}
      <!-- Plan 1.2 Task 3 (M2 guard): one recorded position is a one-choice prompt. -->
      <p class="conflict-text">Resume from {formatClock(entries[0]!.bookPositionMs)} on {entries[0]!.deviceName}?</p>
      <p class="conflict-sub">{@render when(entries[0]!.listenedAt, entries[0]!.offline)}</p>
      <div class="conflict-actions">
        <button class="conflict-primary" onclick={() => onResolve?.(entries[0]!)}>Resume</button>
      </div>
    {:else}
      <p class="conflict-text">You were at {formatClock(entries[0]!.bookPositionMs)} on {entries[0]!.deviceName} and {formatClock(entries[1]!.bookPositionMs)} on {entries[1]!.deviceName}. Which one?</p>
      {#if localMs !== null}
        <p class="conflict-local">On this device: {formatClock(localMs)}</p>
      {/if}
      <div class="conflict-actions conflict-choices">
        {#each entries as entry (entry.deviceId + entry.listenedAt)}
          <button onclick={() => onResolve?.(entry)}>
            <span class="conflict-where">{formatClock(entry.bookPositionMs)} on {entry.deviceName}</span>
            {@render when(entry.listenedAt, entry.offline)}
          </button>
        {/each}
      </div>
    {/if}
  </div>
</div>
