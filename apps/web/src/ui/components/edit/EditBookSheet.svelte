<script lang="ts">
  // Plan 1.6 Tasks 4 and 5: change how a book shows in Bard (mockup
  // edit-book.html). The chapter names are a second view of the same sheet,
  // and so are the ways to another cover (plan 4.1 Task 8).
  // Nothing is stored before Save, and Save sends only what was changed here:
  // another device may have edited the other fields meanwhile.
  import { onDestroy, onMount, tick } from 'svelte';
  import type { BookForEdit } from '../../../app/services';
  import { NoPictureError, type FoundCover } from '../../../core/covers/openLibrary';
  import type { CoverImage } from '../../../core/sync/editStore';
  import {
    formOf,
    keepNames,
    keepSteps,
    loadedNames,
    NEW_SERIES,
    NO_SERIES,
    originalNames,
    readForm,
    showNames,
    type EditForm,
    type FormField,
    type KeptNames,
  } from '../../editForm';
  import Icon from '../../icons/Icon.svelte';
  import { coverLook, type CoverLook } from '../../coverLook';
  import { pictureIn, readPicture } from '../../pastedPicture';
  import { getAppContext, library } from '../../stores/app';
  import CoverArt from '../CoverArt.svelte';
  import Sheet from '../Sheet.svelte';
  import ChapterNames from './ChapterNames.svelte';
  import CoverPicker from './CoverPicker.svelte';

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
      names = loadedNames(loaded);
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
  let previewed = $state.raw<{ url: string; look: CoverLook | null } | null>(null);
  let preparing = $state(false);
  /** The view with the ways to another cover is open. */
  let choosing = $state(false);
  let fileInput = $state<HTMLInputElement | null>(null);
  /** Only the last choice counts, however long an earlier one takes. */
  let coverChoice = 0;
  let getting: AbortController | null = null;
  /** The found cover that is the cover now, and the one that is on its way. */
  let pickedId = $state<number | null>(null);
  let wantedId = $state<number | null>(null);

  /** Why the last choice came to nothing. */
  interface CoverTrouble {
    text: string;
    /** A picture to open outside Bard. */
    link?: string;
  }
  const CANT_OPEN: CoverTrouble = { text: "That image can't be opened. Try a JPG or PNG." };
  /** In the Android app the web view gives a page no picture from the clipboard. */
  const canPaste = !ctx?.backButton;
  const NOTHING_TO_PASTE: CoverTrouble = { text: `No picture to paste. ${canPaste ? 'Copy one first, or choose' : 'Choose'} From device.` };
  const NO_PICTURE: CoverTrouble = { text: 'Open Library has no picture here. Choose another one.' };
  let coverTrouble = $state.raw<CoverTrouble | null>(null);

  const coverIsOriginal = $derived(cover === 'original' || (cover === 'kept' && !book?.coverEdited));

  function preview(image: Blob | null): void {
    if (previewed) URL.revokeObjectURL(previewed.url);
    if (!image) {
      previewed = null;
      return;
    }
    const url = URL.createObjectURL(image);
    previewed = { url, look: null };
    void coverLook(image).then((look) => {
      if (previewed?.url === url) previewed = { url, look };
    });
  }

  onDestroy(() => {
    newChoice();
    preview(null);
  });

  /** What was chosen before no longer counts. */
  function newChoice(): { choice: number; signal: AbortSignal } {
    getting?.abort();
    getting = new AbortController();
    wantedId = null;
    coverTrouble = null;
    preparing = false;
    return { choice: ++coverChoice, signal: getting.signal };
  }

  /** Every way to another cover. `without`: why `get` brought no picture; `unreadable`: what it brought is none. */
  async function takeCover(
    get: (signal: AbortSignal) => Promise<Blob | null>,
    without: (error: unknown) => CoverTrouble,
    unreadable = CANT_OPEN,
    foundId: number | null = null,
  ): Promise<void> {
    const { choice, signal } = newChoice();
    preparing = true;
    wantedId = foundId;
    let image: CoverImage | null = null;
    let trouble = unreadable;
    try {
      const picture = await get(signal);
      if (picture && choice === coverChoice) image = await ctx!.prepareCover(picture).catch(() => null);
      else trouble = without(null);
    } catch (error) {
      trouble = without(error);
    }
    if (choice !== coverChoice) return;
    preparing = false;
    wantedId = null;
    if (!image) {
      coverTrouble = trouble;
      // It may have overtaken the original that Reset was loading.
      if (cover === 'original' && !previewed) await showOriginal(choice);
      return;
    }
    cover = image;
    pickedId = foundId;
    preview(new Blob([new Uint8Array(image.data)], { type: image.mime }));
  }

  function chooseFile(input: HTMLInputElement): void {
    const file = input.files?.[0];
    if (!file) return;
    input.value = ''; // so that the same file can be chosen again
    void takeCover(async () => file, () => CANT_OPEN);
  }

  function chooseFound(c: FoundCover): void {
    const without = (error: unknown): CoverTrouble => {
      if (error instanceof NoPictureError) return NO_PICTURE;
      if (!navigator.onLine) return { text: "You're offline. Connect to the internet to get this picture." };
      const instead = canPaste ? 'copy it, then choose Paste image' : 'save it to your phone, then choose From device';
      return { text: `This picture can't be saved from here. Open it, ${instead}.`, link: c.imageUrl };
    };
    void takeCover((signal) => ctx!.services.fetchCover(c, signal), without, NO_PICTURE, c.id);
  }

  const pasteCover = (get: () => Promise<Blob | null>): void => void takeCover(get, () => NOTHING_TO_PASTE);

  /** Ctrl+V, but not into a field, and not among the chapter names, where the cover doesn't show. */
  function onPasteKey(e: ClipboardEvent): void {
    if (!book || naming || saving || document.activeElement?.matches('input, textarea')) return;
    e.preventDefault();
    const picture = pictureIn(e.clipboardData);
    if (!picture) choosing = true; // the message names the ways of that view
    pasteCover(async () => picture);
  }

  /** A picture that is still on its way is called off: the form can't show why Save would have to wait. */
  async function leaveCovers(): Promise<void> {
    choosing = false;
    coverTrouble = null; // it names the ways of that view
    if (preparing) {
      const { choice } = newChoice();
      if (cover === 'original' && !previewed) void showOriginal(choice);
    }
    await tick();
    formEl?.querySelector<HTMLElement>('.edit-change-cover')?.focus();
  }

  async function resetCover(): Promise<void> {
    const { choice } = newChoice();
    pickedId = null;
    preview(null);
    cover = book?.coverEdited ? 'original' : 'kept';
    if (cover === 'original') await showOriginal(choice);
  }

  async function showOriginal(choice: number): Promise<void> {
    const image = await ctx!.services.originalCover(bookId).catch(() => null);
    if (choice === coverChoice) preview(image);
  }

  // ---- chapter names --------------------------------------------------------

  let names = $state.raw<KeptNames>([]);
  /** The lists that Undo steps back to, until the sheet closes. */
  let namesUndo = $state.raw<KeptNames[]>([]);
  let naming = $state(false);
  /** Of the view that is open now. */
  let selectedCount = $state('');
  let namesTouched = $state(false);

  const originals = $derived(book ? originalNames(book, form.title) : []);

  function openNames(): void {
    namesTouched = false;
    naming = true;
  }

  function keepChapters(next: string[], undo: string[][]): void {
    const before = names;
    names = keepNames(next, originals, before);
    namesUndo = keepSteps(undo.map((list) => keepNames(list, originals, before)), names);
    void leaveNames();
  }

  /** Every way out but Done. It only goes back to the form. */
  function dropNames(): void {
    if (namesTouched && !window.confirm('Discard your changes?')) return;
    void leaveNames();
  }

  async function leaveNames(): Promise<void> {
    naming = false;
    await tick();
    formEl?.querySelector<HTMLElement>('.edit-chapters')?.focus();
  }

  // ---- fields ---------------------------------------------------------------

  const read = $derived(
    book &&
      readForm(
        form,
        names,
        book,
        Object.values($library.series).filter((s) => s.parentSeriesId === null),
        newSeriesId,
      ),
  );
  const errors = $derived(tried && read ? read.errors : {});
  const changed = $derived(
    (naming && namesTouched) ||
      cover !== 'kept' ||
      preparing ||
      (!!read && Object.keys(read.change).length + Object.keys(read.errors).length > 0),
  );

  function reset(field: FormField): void {
    if (!book) return;
    form[field] = formOf(book, 'original')[field];
    if (field === 'series') form.newSeries = '';
  }

  // ---- save and close -------------------------------------------------------

  async function save(e?: SubmitEvent): Promise<void> {
    e?.preventDefault();
    if (!read || saving || preparing) return;
    tried = true;
    saveFailed = false;
    if (Object.keys(read.errors).length > 0) {
      choosing = false; // the fields are in the form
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

  /** Every way out of the form but Save, and Back from both views. */
  function requestClose(): void {
    if (saving) return;
    if (changed && !window.confirm('Discard your changes?')) return;
    onClose();
  }

  let sheet = $state<Sheet | null>(null);
  /** Back came while a drag was taking the sheet out, which asks at its end. */
  let backed = false;

  function onBack(): void {
    if (sheet?.closing()) backed = true;
    else requestClose();
  }

  function onSheetClose(): void {
    const all = !(naming || choosing) || backed;
    backed = false;
    if (all) requestClose();
    else if (naming) dropNames();
    else void leaveCovers();
  }
</script>

<!-- Back and other route changes: the page under the sheet has changed already,
     so an answer of "no" keeps the sheet and its text over the new page. -->
<svelte:window
  onhashchange={onBack}
  onbeforeunload={(e) => {
    // In the Android app no page can be left, and a link to outside would make it ask.
    if (changed && !ctx?.backButton) e.preventDefault();
  }}
  onpaste={onPasteKey}
/>

{#snippet resetButton(field: FormField)}
  <button type="button" aria-label={`Reset ${field}`} disabled={read?.original[field]} onclick={() => reset(field)}>Reset</button>
{/snippet}

{#snippet problem(field: FormField)}
  {#if errors[field]}<p class="notice error" id={`edit-${field}-error`}>{errors[field]}</p>{/if}
{/snippet}

{#snippet coverPreview()}
  <CoverArt
    {bookId}
    title={form.title}
    shape={book?.ebook ? 'tall' : 'square'}
    class="edit-cover"
    alt="Current cover"
    picture={cover === 'kept' ? undefined : previewed}
  />
{/snippet}

{#snippet resetCoverButton()}
  <button type="button" aria-label="Reset cover" disabled={coverIsOriginal} onclick={() => void resetCover()}>Reset</button>
{/snippet}

{#snippet coverNotice()}
  {#if coverTrouble}
    <!-- Under many results it would be out of sight. -->
    <p class="notice error" role="alert" {@attach (el) => el.scrollIntoView?.({ block: 'nearest' })}>
      {coverTrouble.text}
      {#if coverTrouble.link}<a href={coverTrouble.link} target="_blank" rel="noopener noreferrer">Open the picture</a>{/if}
    </p>
  {/if}
{/snippet}

<Sheet bind:this={sheet} open title={naming ? 'Chapter names' : choosing ? 'Change cover' : 'Edit book'} aside={naming ? selectedCount : ''} onClose={onSheetClose}>
  <div class="edit-book">
    {#if !naming}<input type="file" accept="image/*" hidden bind:this={fileInput} onchange={(e) => chooseFile(e.currentTarget)} />{/if}
    {#if loadFailed}
      <p class="notice error" role="alert">Couldn't load this book. It may no longer be in your library.</p>
    {:else if !book}
      <p class="notice edit-loading" role="status">Loading…</p>
    {:else if naming && book.chapters}
      <ChapterNames
        chapters={book.chapters}
        {originals}
        initial={showNames(names, originals)}
        undo={namesUndo.map((list) => showNames(list, originals))}
        bind:count={selectedCount}
        bind:changed={namesTouched}
        onDone={keepChapters}
        onCancel={dropNames}
      />
    {:else if choosing}
      <fieldset disabled={saving}>
        <div class="edit-cover-row">
          {@render coverPreview()}
          <div class="edit-cover-actions">
            {@render resetCoverButton()}
            <p class="edit-note" role="status">{preparing ? 'Getting the picture…' : typeof cover === 'object' ? 'New cover. Save to keep it.' : ''}</p>
          </div>
        </div>
        <CoverPicker
          title={form.title}
          author={form.author}
          ebook={book.ebook}
          chosen={wantedId ?? pickedId}
          onPick={chooseFound}
          onPaste={canPaste ? () => pasteCover(readPicture) : undefined}
          onDevice={() => fileInput?.click()}
          notice={coverNotice}
        />
        {#if saveFailed}<p class="notice error" role="alert">Couldn't save. Try again.</p>{/if}
        <div class="edit-actions">
          <button type="button" onclick={() => void leaveCovers()}>Back</button>
          <button type="button" class="edit-save" disabled={preparing} onclick={() => void save()}>Save</button>
        </div>
      </fieldset>
    {:else}
      <form bind:this={formEl} onsubmit={save} autocomplete="off" novalidate>
        <fieldset disabled={saving}>
          <div class="edit-cover-row">
            {@render coverPreview()}
            <div class="edit-cover-actions">
              <button type="button" class="edit-change-cover" onclick={() => (choosing = true)}>Change cover</button>
              {@render resetCoverButton()}
            </div>
            {@render coverNotice()}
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

          {#if !book.ebook}
            <button
              type="button"
              class="edit-chapters"
              disabled={!book.chapters}
              aria-describedby={book.chapters ? undefined : 'edit-chapters-offline'}
              onclick={openNames}
            >
              <span>Chapter names</span>
              <span class="edit-count">
                {#if book.chapters}{book.chapters.length} {book.chapters.length === 1 ? 'chapter' : 'chapters'}{/if}
                <Icon name="chevron-right" size={14} />
              </span>
            </button>
            {#if !book.chapters}
              <p class="edit-note" id="edit-chapters-offline">Connect to the internet to load this book's chapters.</p>
            {/if}
          {/if}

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
