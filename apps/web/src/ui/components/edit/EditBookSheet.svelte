<script lang="ts">
  // Plan 1.6 Task 4: change how a book shows in Bard (mockup edit-book.html,
  // left sheet). Nothing is stored before Save, and Save sends only what was
  // changed here: another device may have edited the other fields meanwhile.
  import { onDestroy, onMount, tick } from 'svelte';
  import type { BookForEdit } from '../../../app/services';
  import type { CoverImage } from '../../../core/sync/editStore';
  import { formOf, NEW_SERIES, NO_SERIES, readForm, type EditForm, type FormField } from '../../editForm';
  import Icon from '../../icons/Icon.svelte';
  import { coverUrls, getAppContext, library, placeholderGradient } from '../../stores/app';
  import Sheet from '../Sheet.svelte';

  let { bookId, onClose }: { bookId: string; onClose: () => void } = $props();

  const ctx = getAppContext();
  const newSeriesId = `bard-series-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  let book = $state.raw<BookForEdit | null>(null);
  let loadFailed = $state(false);
  let form = $state<EditForm>({ title: '', author: '', series: NO_SERIES, newSeries: '', number: '' });
  let formEl = $state<HTMLFormElement | null>(null);
  /** Save was pressed: from then on, fields say what is wrong with them. */
  let tried = $state(false);
  let saving = $state(false);
  let saveFailed = $state(false);

  onMount(async () => {
    try {
      const loaded = await ctx!.services.bookForEdit(bookId);
      form = formOf(loaded, 'current');
      book = loaded;
    } catch {
      loadFailed = true;
      return;
    }
    // Only the cross was there to take the focus. A button, not a field: no phone keyboard.
    await tick();
    if (document.activeElement?.matches('.sheet-close')) formEl?.querySelector('button')?.focus();
  });

  // ---- cover ----------------------------------------------------------------

  /** `kept`: as it is; `original`: Reset; else the image chosen here. */
  let cover = $state.raw<'kept' | 'original' | CoverImage>('kept');
  /** An image chosen here, or the original after Reset. */
  let previewUrl = $state('');
  let preparing = $state(false);
  let coverFailed = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);
  /** Only the last choice counts, however long an earlier one takes. */
  let coverChoice = 0;

  const coverUrl = $derived(cover === 'kept' ? $coverUrls[bookId] : previewUrl);
  const coverIsOriginal = $derived(cover === 'original' || (cover === 'kept' && !book?.coverEdited));

  function preview(image: Blob | null): void {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = image ? URL.createObjectURL(image) : '';
  }

  onDestroy(() => {
    coverChoice += 1;
    preview(null);
  });

  async function chooseCover(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    if (!file) return;
    input.value = ''; // so that the same file can be chosen again
    const choice = ++coverChoice;
    preparing = true;
    coverFailed = false;
    const image = await ctx!.prepareCover(file).catch(() => null);
    if (choice !== coverChoice) return;
    preparing = false;
    if (!image) {
      coverFailed = true;
      // It may have overtaken the original that Reset was loading.
      if (cover === 'original' && !previewUrl) await showOriginal(choice);
      return;
    }
    cover = image;
    preview(new Blob([new Uint8Array(image.data)], { type: image.mime }));
  }

  async function resetCover(): Promise<void> {
    const choice = ++coverChoice;
    preparing = false;
    coverFailed = false;
    preview(null);
    cover = book?.coverEdited ? 'original' : 'kept';
    if (cover === 'original') await showOriginal(choice);
  }

  async function showOriginal(choice: number): Promise<void> {
    const image = await ctx!.services.originalCover(bookId).catch(() => null);
    if (choice === coverChoice) preview(image);
  }

  // ---- fields ---------------------------------------------------------------

  const read = $derived(
    book &&
      readForm(
        form,
        book,
        Object.values($library.series).filter((s) => s.parentSeriesId === null),
        newSeriesId,
      ),
  );
  const errors = $derived(tried && read ? read.errors : {});
  const changed = $derived(
    cover !== 'kept' || preparing || (!!read && Object.keys(read.change).length + Object.keys(read.errors).length > 0),
  );

  function reset(field: FormField): void {
    if (!book) return;
    form[field] = formOf(book, 'original')[field];
    if (field === 'series') form.newSeries = '';
  }

  // ---- save and close -------------------------------------------------------

  async function save(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    if (!read || saving || preparing) return;
    tried = true;
    saveFailed = false;
    if (Object.keys(read.errors).length > 0) {
      await tick();
      formEl?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    if (!changed) {
      onClose();
      return;
    }
    const focused = document.activeElement;
    saving = true;
    try {
      const { change } = read;
      if (typeof cover === 'object') await ctx!.services.saveBookEdit(bookId, change, cover);
      else await ctx!.services.saveBookEdit(bookId, cover === 'original' ? { ...change, cover: null } : change);
      onClose();
    } catch {
      saveFailed = true;
    } finally {
      saving = false;
    }
    if (!saveFailed) return;
    // Being disabled took the focus from it.
    await tick();
    if (document.activeElement === document.body && focused instanceof HTMLElement) focused.focus();
  }

  /** Every way out but Save: Cancel, the cross, Escape, the backdrop, and Back. */
  function requestClose(): void {
    if (saving) return;
    if (changed && !window.confirm('Discard your changes?')) return;
    onClose();
  }
</script>

<!-- Back and other route changes: the page under the sheet has changed already,
     so an answer of "no" keeps the sheet and its text over the new page. -->
<svelte:window
  onhashchange={requestClose}
  onbeforeunload={(e) => {
    if (changed) e.preventDefault();
  }}
/>

{#snippet resetButton(field: FormField)}
  <button type="button" aria-label={`Reset ${field}`} disabled={read?.original[field]} onclick={() => reset(field)}>Reset</button>
{/snippet}

{#snippet problem(field: FormField)}
  {#if errors[field]}<p class="notice error" id={`edit-${field}-error`}>{errors[field]}</p>{/if}
{/snippet}

<Sheet open title="Edit book" onClose={requestClose}>
  <div class="edit-book">
    {#if loadFailed}
      <p class="notice error" role="alert">Couldn't load this book. It may no longer be in your library.</p>
    {:else if !book}
      <p class="notice edit-loading" role="status">Loading…</p>
    {:else}
      <form bind:this={formEl} onsubmit={save} autocomplete="off" novalidate>
        <fieldset disabled={saving}>
          <div class="edit-cover-row">
            {#if coverUrl}
              <img class="edit-cover" src={coverUrl} alt="Current cover" />
            {:else}
              <div class="edit-cover" role="img" aria-label="Current cover" style={`background: ${placeholderGradient(bookId)}`}></div>
            {/if}
            <div class="edit-cover-actions">
              <button type="button" onclick={() => fileInput?.click()}>Change cover</button>
              <input type="file" accept="image/*" hidden bind:this={fileInput} onchange={(e) => void chooseCover(e.currentTarget)} />
              <button type="button" aria-label="Reset cover" disabled={coverIsOriginal} onclick={() => void resetCover()}>Reset</button>
            </div>
            {#if coverFailed}
              <p class="notice error" role="alert">That image can't be opened. Try a JPG or PNG.</p>
            {/if}
          </div>

          <div class="edit-field">
            <label for="edit-title">Title</label>
            <input
              type="text"
              id="edit-title"
              bind:value={form.title}
              aria-invalid={errors.title ? 'true' : undefined}
              aria-describedby={errors.title ? 'edit-title-error' : undefined}
            />
            {@render resetButton('title')}
            {@render problem('title')}
          </div>

          <div class="edit-field">
            <label for="edit-author">Author</label>
            <input type="text" id="edit-author" bind:value={form.author} />
            {@render resetButton('author')}
          </div>

          <div class="edit-field">
            <label for="edit-series">Series</label>
            <select id="edit-series" bind:value={form.series}>
              <option value={NO_SERIES}>None</option>
              {#each book.seriesOptions as s (s.id)}
                <option value={s.id}>{s.label}</option>
              {/each}
              <option value={NEW_SERIES}>New series…</option>
            </select>
            {@render resetButton('series')}
          </div>

          {#if form.series === NEW_SERIES}
            <div class="edit-field">
              <label for="edit-new-series">Series name</label>
              <input
                type="text"
                id="edit-new-series"
                bind:value={form.newSeries}
                aria-invalid={errors.series ? 'true' : undefined}
                aria-describedby={errors.series ? 'edit-series-error' : undefined}
              />
              {@render problem('series')}
            </div>
          {/if}

          <div class="edit-field">
            <label for="edit-number">Number in series</label>
            <input
              type="text"
              inputmode="decimal"
              id="edit-number"
              bind:value={form.number}
              aria-invalid={errors.number ? 'true' : undefined}
              aria-describedby={errors.number ? 'edit-number-error' : undefined}
            />
            {@render resetButton('number')}
            {@render problem('number')}
          </div>

          <!-- Task 5 opens the chapter view from here. -->
          <button type="button" class="edit-chapters" disabled>
            <span>Chapter names</span>
            <span class="edit-count">
              {#if book.chapters}{book.chapters.length} {book.chapters.length === 1 ? 'chapter' : 'chapters'}{/if}
              <Icon name="chevron-right" size={14} />
            </span>
          </button>

          <p class="edit-note">Only changes how Bard shows this book. Your files stay as they are.</p>
          {#if saveFailed}<p class="notice error" role="alert">Couldn't save. Try again.</p>{/if}
          <div class="edit-actions">
            <button type="button" onclick={requestClose}>Cancel</button>
            <button type="submit" class="edit-save" disabled={preparing}>Save</button>
          </div>
        </fieldset>
      </form>
    {/if}
  </div>
</Sheet>
