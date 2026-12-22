<script lang="ts">
  // Plan 1.6 Task 5: the chapter names and the tools that change many at once
  // (mockup edit-book.html, right sheet). It lives for one visit: the sheet
  // keeps the names and the steps to undo when it hears `onDone`.
  import { onMount, tick } from 'svelte';
  import { linkTwins, numberFrom, replaceInAll, selectRange, shiftNumbers, type ToolResult } from '../../chapterTools';
  import { formatClock } from '../../stores/app';

  let {
    chapters,
    originals,
    initial,
    undo,
    count = $bindable(''),
    changed = $bindable(false),
    onDone,
    onCancel,
  }: {
    chapters: Array<{ key: string; startMs: number }>;
    /** What each name goes back to. */
    originals: string[];
    /** The names, and the lists to step back to, from the visit before. */
    initial: string[];
    undo: string[][];
    /** For the sheet's heading: how many are selected. */
    count?: string;
    /** Whether leaving now would lose something. */
    changed?: boolean;
    onDone: (names: string[], undo: string[][]) => void;
    onCancel: () => void;
  } = $props();

  // svelte-ignore state_referenced_locally
  const before = initial;
  let names = $state.raw(before);
  // svelte-ignore state_referenced_locally
  let history = $state.raw(undo);
  let selected = $state.raw<ReadonlySet<number>>(new Set());
  /** Type in all: where the others count from; null = off. */
  let typing = $state<'start' | 'end' | null>(null);
  let ranging = $state(false);
  let message = $state('Tick chapters to change several at once.');
  let first = $state<number | null>(1);
  let root = $state<HTMLElement | null>(null);

  /** The last tick: where Range and Shift-click start. */
  let anchor: number | null = null;
  /** The name whose typing is still one step to undo. */
  let run: number | null = null;
  /** A character or word that is being composed. Its field is ahead of `names`. */
  let composing: { i: number; field: HTMLInputElement } | null = null;
  /** What was selected in the field when the edit began. */
  let replaced = { start: 0, end: 0 };

  const keys = $derived(chapters.map((c) => c.key));
  const none = $derived(selected.size === 0);

  onMount(() => {
    select(selected);
    root?.closest('.sheet')?.scrollTo?.(0, 0);
    root?.querySelector('button')?.focus();
  });

  // ---- changes and steps ----------------------------------------------------

  /** `typed`: the name being typed in; typing on in it adds to the same step. */
  function change(next: string[], typed: number | null = null): void {
    next = linkTwins(keys, originals, names, next, typed ?? undefined);
    if (next.some((name, i) => name !== names[i])) {
      if (typed === null || typed !== run) history = [...history, names];
      show(next);
    }
    run = typed;
  }

  function show(next: string[]): void {
    names = next;
    changed = next.some((name, i) => name !== before[i]);
  }

  function undoLast(): void {
    finish();
    const last = history.at(-1);
    if (!last) return;
    history = history.slice(0, -1);
    run = null;
    show(last);
    message = 'Undone.';
  }

  // ---- selecting ------------------------------------------------------------

  function select(next: ReadonlySet<number>): void {
    selected = next;
    run = null;
    if (next.size === 0) typing = null;
    count = `${next.size} of ${names.length} selected`;
  }

  function selectAll(): void {
    finish();
    select(new Set(names.keys()));
    ranging = false;
    message = 'All selected.';
  }

  function clear(): void {
    finish();
    select(new Set());
    ranging = false;
    anchor = null;
    message = 'Tick chapters to change several at once.';
  }

  function toggleRange(): void {
    ranging = !ranging;
    anchor = null;
    message = ranging ? 'Tick the first chapter.' : '';
  }

  function tickBox(i: number, e: MouseEvent & { currentTarget: HTMLInputElement }): void {
    finish();
    const box = e.currentTarget;
    if ((e.shiftKey || ranging) && anchor !== null) {
      select(selectRange(selected, anchor, i));
      ranging = false;
      message = `${selected.size} selected.`;
    } else {
      const next = new Set(selected);
      if (box.checked || ranging) next.add(i);
      else next.delete(i);
      select(next);
      if (ranging) message = 'Now tick the last chapter.';
    }
    anchor = i;
    box.checked = selected.has(i); // the click may have unticked one that stays
  }

  // ---- tools ----------------------------------------------------------------

  function renumber(tool: () => ToolResult): void {
    finish();
    const r = tool();
    if ('error' in r) {
      message = "Numbers can't go below 0. Nothing changed.";
      return;
    }
    change(r.names);
    message = `${r.changed} renumbered.` + (r.skipped ? ` ${r.skipped} without a number left alone.` : '');
  }

  function applyNumbers(): void {
    const start = first;
    if (start === null || !Number.isSafeInteger(start) || start < 0) message = 'Enter a whole number first.';
    else renumber(() => numberFrom(names, selected, start));
  }

  function toggleTyping(from: 'start' | 'end'): void {
    finish();
    typing = typing === from ? null : from;
    run = null;
    message = typing ? 'Now edit any selected name. The others change at the same spot.' : '';
  }

  function resetSelected(): void {
    finish();
    change(names.map((name, i) => (selected.has(i) ? originals[i]! : name)));
    message = `${selected.size} reset.`;
  }

  // ---- typing ---------------------------------------------------------------

  function edit(i: number, field: HTMLInputElement): void {
    const next = field.value;
    const { start, end } = replaced;
    replaced = { start: 0, end: 0 };
    if (next === names[i]) return;
    const inAll = typing !== null && selected.has(i);
    const caret = field.selectionEnd ?? next.length;
    const r = replaceInAll(names, inAll ? selected : new Set(), i, next, { start, end, caret }, typing ?? 'start');
    if ('error' in r) return;
    change(r.names, i);
    if (inAll) message = r.skipped ? `${r.skipped} too short to change at this spot.` : `Typing in ${selected.size} chapters at once.`;
  }

  function noteSelection(field: HTMLInputElement): void {
    if (!composing) replaced = { start: field.selectionStart ?? 0, end: field.selectionEnd ?? 0 };
  }

  function onInput(i: number, e: Event & { currentTarget: HTMLInputElement }): void {
    if (composing || (e instanceof InputEvent && e.isComposing)) {
      composing ??= { i, field: e.currentTarget };
      changed = true; // leaving now must ask
      return;
    }
    edit(i, e.currentTarget);
  }

  /**
   * What is being composed counts as typed: at its end, when the field loses
   * focus, and before a tool works on the names. Whichever comes later finds
   * nothing left to do.
   */
  function finish(): void {
    const c = composing;
    if (!c) return;
    composing = null;
    edit(c.i, c.field);
    show(names); // `changed` was only a guess
    // A tool may put the old name back at once. Svelte then sees no change, and
    // the field would keep the composed text.
    void tick().then(() => {
      if (c.field.value !== names[c.i]) c.field.value = names[c.i]!;
    });
  }

  function done(): void {
    finish();
    onDone(names, history);
  }
</script>

{#snippet typeInAll(from: 'start' | 'end', label: string)}
  <button type="button" disabled={none} aria-pressed={typing === from} onclick={() => toggleTyping(from)}>{label}</button>
{/snippet}

<div class="chapter-names" bind:this={root}>
  <div class="ch-tools">
    <div class="ch-select">
      <button type="button" onclick={selectAll}>Select all</button>
      <button type="button" aria-pressed={ranging} onclick={toggleRange}>Range</button>
      <button type="button" onclick={clear}>Clear</button>
    </div>
    <div class="ch-tool" role="group" aria-labelledby="ch-shift">
      <span id="ch-shift">Shift numbers</span>
      <div class="ch-two">
        <button type="button" disabled={none} onclick={() => renumber(() => shiftNumbers(names, selected, -1))}>− 1</button>
        <button type="button" disabled={none} onclick={() => renumber(() => shiftNumbers(names, selected, 1))}>+ 1</button>
      </div>
    </div>
    <div class="ch-tool">
      <label for="ch-first">Number from</label>
      <div class="ch-two">
        <input type="number" inputmode="numeric" id="ch-first" min="0" bind:value={first} />
        <button type="button" disabled={none} onclick={applyNumbers}>Apply</button>
      </div>
    </div>
    <div class="ch-tool" role="group" aria-labelledby="ch-type">
      <span id="ch-type">Type in all</span>
      <div class="ch-two">
        {@render typeInAll('start', 'From start')}
        {@render typeInAll('end', 'From end')}
      </div>
    </div>
    <div class="ch-two">
      <button type="button" disabled={history.length === 0} onclick={undoLast}>Undo</button>
      <button type="button" disabled={none} onclick={resetSelected}>Reset selected</button>
    </div>
    <p class="ch-message" role="status">{message}</p>
  </div>

  <!-- By place: two chapters can have the same key. -->
  <ol class="ch-list">
    {#each names as name, i}
      <li class={{ selected: selected.has(i) }}>
        <label>
          <input type="checkbox" aria-label={`Select chapter ${i + 1}`} checked={selected.has(i)} onclick={(e) => tickBox(i, e)} />
          <span class="ch-time">{formatClock(chapters[i]!.startMs)}</span>
        </label>
        <input
          type="text"
          aria-label={`Name of chapter ${i + 1}`}
          autocomplete="off"
          value={name}
          placeholder={originals[i]}
          onbeforeinput={(e) => noteSelection(e.currentTarget)}
          oninput={(e) => onInput(i, e)}
          oncompositionstart={(e) => {
            finish();
            noteSelection(e.currentTarget);
            composing = { i, field: e.currentTarget };
          }}
          oncompositionend={finish}
          onblur={finish}
        />
      </li>
    {/each}
  </ol>

  <div class="edit-actions">
    <button type="button" onclick={onCancel}>Cancel</button>
    <button type="button" class="edit-save" onclick={done}>Done</button>
  </div>
</div>
