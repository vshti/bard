<script lang="ts">
  // Plan 1.6 Tasks 4 and 5: change how a book shows in Bard (mockup
  // edit-book.html). The chapter names are a second view of the same sheet,
  // and so are the ways to another cover (plan 4.1 Task 8).
  // Nothing is stored before Save, and Save sends only what was changed here:
  // another device may have edited the other fields meanwhile.
  import { onDestroy, onMount, tick } from 'svelte';
  import { get } from 'svelte/store';
  import type { BookForEdit } from '../../../app/services';
  import type { Details } from '../../../app/hardcover';
  import type { FoundCover } from '../../../core/covers/openLibrary';
  import type { BackgroundSide } from '../../../core/library/edits';
  import type { CoverImage } from '../../../core/sync/editStore';
  import {
    acceptChoices,
    followSaid,
    formOf,
    keepNames,
    keepSteps,
    loadedNames,
    NEW_SERIES,
    NO_SERIES,
    originalNames,
    readForm,
    saidText,
    showNames,
    type Choice,
    type EditForm,
    type FormField,
    type KeptNames,
  } from '../../editForm';
  import Icon from '../../icons/Icon.svelte';
  import { pictureIn, readPicture } from '../../pastedPicture';
  import { bookTotalMs } from '../../libraryView';
  import { bookBackgrounds, getAppContext, indexEntries, library } from '../../stores/app';
  import CoverArt from '../CoverArt.svelte';
  import Sheet from '../Sheet.svelte';
  import { CANT_OPEN, CoverDraft, isNoPicture, NO_PICTURE, type CoverTrouble } from './coverDraft.svelte';
  import BackgroundRow from './BackgroundRow.svelte';
  import ChapterNames from './ChapterNames.svelte';
  import CoverPicker from './CoverPicker.svelte';
  import FromHardcover from './FromHardcover.svelte';

  let { bookId, onClose }: { bookId: string; onClose: () => void } = $props();

  const ctx = getAppContext();
  const newSeriesId = `bard-series-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

  let book = $state.raw<BookForEdit | null>(null);
  let loadFailed = $state(false);
  let form = $state<EditForm>({ title: '', author: '', series: NO_SERIES, newSeries: '', number: '', ...saidText(null) });
  /** What Hardcover says, as the form goes by it. */
  let said = $state.raw(saidText(null));
  let formEl = $state<HTMLFormElement | null>(null);
  /** Save was pressed: from then on, fields say what is wrong with them. */
  let tried = $state(false);
  let saving = $state(false);
  let saveFailed = $state(false);

  onMount(async () => {
    try {
      const loaded = await ctx!.services.bookForEdit(bookId);
      said = saidText(hardcover && (await savedDetails()));
      form = formOf(loaded, 'current', said);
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

  // ---- Hardcover ------------------------------------------------------------

  const hardcover = ctx?.hardcover;
  let asking = $state(false);
  let answer = $state.raw<Details | null>(null);

  async function savedDetails(): Promise<Details | null> {
    await hardcover!.load().catch(() => {});
    return hardcover!.stateOf(get(hardcover!.links)[bookId], undefined).details;
  }

  function takeDetails(fields: Array<Choice['field']>, details: Details): void {
    // What wasn't ticked stays as the sheet has it, also when that is nothing.
    form = acceptChoices(form, fields, book!, details);
    said = saidText(details);
    accepted = fields.length;
    void leaveAsking();
  }
  /** So many were taken; Save has yet to store them. */
  let accepted = $state(0);

  /** Every way back but that one. */
  function dropDetails(): void {
    if (answer && book) {
      const next = saidText(answer);
      form = followSaid(form, book, said, next);
      said = next;
    }
    void leaveAsking();
  }

  async function leaveAsking(): Promise<void> {
    asking = false;
    answer = null;
    await tick();
    formEl?.querySelector<HTMLElement>('.edit-hardcover')?.focus();
  }

  // ---- cover ----------------------------------------------------------------

  const prepare = (picture: Blob): Promise<CoverImage | null> => ctx!.prepareCover(picture);
  const own = new CoverDraft({ isEdited: () => !!book?.coverEdited, original: () => ctx!.services.originalCover(bookId), prepare });
  /** Plan 4.3 Task 8: of a narrated ebook, for the player. Without one of its own it is the book's. */
  const audio = new CoverDraft({ isEdited: () => !!book?.audioCover?.edited, original: async () => null, prepare });
  /** What Home shows them at: a wide window on a sharp screen, a phone. */
  const background = (side: BackgroundSide, longSide: number): CoverDraft =>
    new CoverDraft({
      isEdited: () => !!$bookBackgrounds[bookId]?.[side],
      original: async () => null,
      prepare: (picture) => ctx!.prepareCover(picture, { longSide, quality: 0.8 }),
    });
  const backgrounds = { wide: background('wide', 2560), tall: background('tall', 1920) };
  const SIDES: BackgroundSide[] = ['wide', 'tall'];
  const drafts = [own, audio, backgrounds.wide, backgrounds.tall];
  let storedBackgrounds = $state.raw<Partial<Record<BackgroundSide, string>>>({});
  $effect(() => {
    const names = $bookBackgrounds[bookId] ?? {};
    let isOld = false;
    const urls: Partial<Record<BackgroundSide, string>> = {};
    void Promise.all(
      SIDES.map(async (side) => {
        const image = names[side] && (await ctx!.services.background(names[side]));
        if (image && !isOld) urls[side] = URL.createObjectURL(image);
      }),
    ).then(() => {
      if (!isOld) storedBackgrounds = urls;
    });
    return () => {
      isOld = true;
      for (const url of Object.values(urls)) URL.revokeObjectURL(url);
    };
  });
  /** The one that the file being chosen is for. */
  let filing: CoverDraft | null = null;

  /** The one whose view with the ways to another cover is open. */
  let choosing = $state.raw<CoverDraft | null>(null);
  let fileInput = $state<HTMLInputElement | null>(null);

  /** In the Android app the web view gives a page no picture from the clipboard. */
  const canPaste = !ctx?.backButton;
  const NOTHING_TO_PASTE: CoverTrouble = { text: `No picture to paste. ${canPaste ? 'Copy one first, or choose' : 'Choose'} From device.` };

  onDestroy(() => {
    for (const d of drafts) d.drop();
  });

  function chooseFile(input: HTMLInputElement): void {
    const file = input.files?.[0];
    if (!file) return;
    input.value = ''; // so that the same file can be chosen again
    void (filing ?? choosing ?? own).take(async () => file, () => CANT_OPEN);
    filing = null;
  }

  function chooseFound(c: FoundCover): void {
    const without = (error: unknown): CoverTrouble => {
      if (isNoPicture(error)) return NO_PICTURE;
      if (!navigator.onLine) return { text: "You're offline. Connect to the internet to get this picture." };
      const instead = canPaste ? 'copy it, then choose Paste image' : 'save it to your phone, then choose From device';
      return { text: `This picture can't be saved from here. Open it, ${instead}.`, link: c.imageUrl };
    };
    void choosing?.take((signal) => ctx!.services.fetchCover(c, signal), without, NO_PICTURE, c.id);
  }

  /** What a draft shows in place of the stored cover. */
  const pictureOf = (d: CoverDraft): CoverDraft['previewed'] | undefined => (d.cover === 'kept' ? undefined : d.previewed);

  const pasteCover = (get: () => Promise<Blob | null>): void => void (choosing ?? own).take(get, () => NOTHING_TO_PASTE);

  /** Ctrl+V, but not into a field, and not among the chapter names, where the cover doesn't show. */
  function onPasteKey(e: ClipboardEvent): void {
    if (!book || naming || asking || saving || document.activeElement?.matches('input, textarea')) return;
    e.preventDefault();
    const picture = pictureIn(e.clipboardData);
    if (!picture) choosing ??= own; // the message names the ways of that view
    pasteCover(async () => picture);
  }

  async function leaveCovers(): Promise<void> {
    const button = choosing === audio ? '.edit-change-audio' : '.edit-change-cover';
    choosing?.callOff();
    choosing = null;
    await tick();
    formEl?.querySelector<HTMLElement>(button)?.focus();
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
        said,
      ),
  );
  const errors = $derived(tried && read ? read.errors : {});
  const changed = $derived(
    (naming && namesTouched) ||
      drafts.some((d) => d.cover !== 'kept' || d.preparing) ||
      (!!read && Object.keys(read.change).length + Object.keys(read.errors).length > 0),
  );

  function reset(field: FormField): void {
    if (!book) return;
    form[field] = formOf(book, 'original', said)[field];
    if (field === 'series') form.newSeries = '';
  }

  // ---- save and close -------------------------------------------------------

  async function save(e?: SubmitEvent): Promise<void> {
    e?.preventDefault();
    if (!read || saving || drafts.some((d) => d.preparing)) return;
    tried = true;
    saveFailed = false;
    if (Object.keys(read.errors).length > 0) {
      choosing = null; // the fields are in the form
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
      const { cover } = own;
      if (typeof cover === 'object') await ctx!.services.saveBookEdit(bookId, change, cover);
      else await ctx!.services.saveBookEdit(bookId, cover === 'original' ? { ...change, cover: null } : change);
      if (audio.cover !== 'kept') await ctx!.services.saveAudioCover(bookId, audio.cover === 'original' ? null : audio.cover);
      for (const side of SIDES) {
        const picture = backgrounds[side].cover;
        if (picture !== 'kept') await ctx!.services.saveBackground(bookId, side, picture === 'original' ? null : picture);
      }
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
    const all = !(naming || choosing || asking) || backed;
    backed = false;
    if (all) requestClose();
    else if (naming) dropNames();
    else if (asking) dropDetails();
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

{#snippet coverPreview(draft: CoverDraft)}
  <CoverArt
    {bookId}
    title={form.title}
    shape={book?.ebook && draft === own ? 'tall' : 'own'}
    ebook={!!book?.ebook && (draft === own || audio.isOriginal)}
    voice={draft === audio && !audio.isOriginal}
    class="edit-cover"
    alt={draft === audio ? 'Current audiobook cover' : 'Current cover'}
    picture={draft === audio && audio.isOriginal ? pictureOf(own) : pictureOf(draft)}
  />
{/snippet}

{#snippet resetCoverButton(draft: CoverDraft)}
  <button type="button" aria-label={draft === audio ? 'Reset audiobook cover' : 'Reset cover'} disabled={draft.isOriginal} onclick={() => void draft.reset()}>Reset</button>
{/snippet}

{#snippet noticeOf(draft: CoverDraft)}
  {#if draft.trouble}
    <!-- Under many results it would be out of sight. -->
    <p class="notice error" role="alert" {@attach (el) => el.scrollIntoView?.({ block: 'nearest' })}>
      {draft.trouble.text}
      {#if draft.trouble.link}<a href={draft.trouble.link} target="_blank" rel="noopener noreferrer">Open the picture</a>{/if}
    </p>
  {/if}
{/snippet}

{#snippet coverNotice()}
  {#if choosing}{@render noticeOf(choosing)}{/if}
{/snippet}

<Sheet bind:this={sheet} open side title={naming ? 'Chapter names' : asking ? 'From Hardcover' : choosing === audio ? 'Change audiobook cover' : choosing ? 'Change cover' : 'Edit book'} aside={naming ? selectedCount : ''} onClose={onSheetClose}>
  <div class={asking ? undefined : 'edit-book'}>
    {#if !naming && !asking}<input type="file" accept="image/*" hidden bind:this={fileInput} onchange={(e) => chooseFile(e.currentTarget)} />{/if}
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
    {:else if asking && hardcover}
      <FromHardcover
        {hardcover}
        {bookId}
        {book}
        {form}
        seconds={book.ebook ? undefined : bookTotalMs({ index: $indexEntries }, bookId) / 1000 || undefined}
        bind:details={answer}
        onUse={takeDetails}
        onBack={dropDetails}
      />
    {:else if choosing}
      <fieldset disabled={saving}>
        <div class="edit-cover-row">
          {@render coverPreview(choosing)}
          <div class="edit-cover-actions">
            {@render resetCoverButton(choosing)}
            <p class="edit-note" role="status">{choosing.preparing ? 'Getting the picture…' : typeof choosing.cover === 'object' ? 'New cover. Save to keep it.' : ''}</p>
          </div>
        </div>
        <CoverPicker
          title={form.title}
          author={form.author}
          ebook={book.ebook && choosing === own}
          {bookId}
          chosen={choosing.wantedId ?? choosing.pickedId}
          onPick={chooseFound}
          onPaste={canPaste ? () => pasteCover(readPicture) : undefined}
          onDevice={() => {
            filing = null; // a chooser that was closed left it
            fileInput?.click();
          }}
          notice={coverNotice}
        />
        {#if saveFailed}<p class="notice error" role="alert">Couldn't save. Try again.</p>{/if}
        <div class="edit-actions">
          <button type="button" onclick={() => void leaveCovers()}>Back</button>
          <button type="button" class="edit-save" disabled={choosing.preparing} onclick={() => void save()}>Save</button>
        </div>
      </fieldset>
    {:else}
      <form bind:this={formEl} onsubmit={save} autocomplete="off" novalidate>
        <fieldset disabled={saving}>
          <div class="edit-cover-row">
            {@render coverPreview(own)}
            <div class="edit-cover-actions">
              {#if book.audioCover}<p class="edit-cover-name">Book cover</p>{/if}
              <button type="button" class="edit-change-cover" onclick={() => (choosing = own)}>Change cover</button>
              {@render resetCoverButton(own)}
            </div>
            {@render noticeOf(own)}
          </div>
          {#if book.audioCover}
            <div class="edit-cover-row">
              {@render coverPreview(audio)}
              <div class="edit-cover-actions">
                <p class="edit-cover-name">Audiobook cover</p>
                <button type="button" class="edit-change-audio" aria-label="Change audiobook cover" onclick={() => (choosing = audio)}>Change cover</button>
                {@render resetCoverButton(audio)}
              </div>
              {@render noticeOf(audio)}
            </div>
          {/if}

          <BackgroundRow
            drafts={backgrounds}
            stored={storedBackgrounds}
            onDevice={(draft) => {
              filing = draft;
              fileInput?.click();
            }}
          />
          {@render noticeOf(backgrounds.wide)}
          {@render noticeOf(backgrounds.tall)}

          {#if hardcover}
            <button type="button" class="edit-chapters edit-hardcover" onclick={() => (asking = true)}>
              <span>Get details from Hardcover</span>
              <span class="edit-count"><Icon name="chevron-right" size={14} /></span>
            </button>
            <p class="edit-note edit-accepted" role="status">{accepted > 0 && changed ? 'Filled in from Hardcover. Save to keep it.' : ''}</p>
          {/if}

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

          {#if !book.ebook || book.audioCover}
          <div class="edit-field">
            <label for="edit-narrator">Narrator</label>
            <input
              type="text"
              id="edit-narrator"
              bind:value={form.narrator}
            />
            {@render resetButton('narrator')}
          </div>
          {/if}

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

          <div class="edit-field">
            <label for="edit-year">First published</label>
            <input
              type="text"
              id="edit-year"
              inputmode="numeric"
              maxlength="4"
              bind:value={form.year}
              aria-invalid={errors.year ? 'true' : undefined}
              aria-describedby={errors.year ? 'edit-year-error' : undefined}
            />
            {@render resetButton('year')}
            {@render problem('year')}
          </div>

          <div class="edit-field">
            <label for="edit-description">Description</label>
            <textarea id="edit-description" rows="5" bind:value={form.description}></textarea>
            {@render resetButton('description')}
          </div>

          <div class="edit-field">
            <label for="edit-genres">Genres, with commas between them</label>
            <input
              type="text"
              id="edit-genres"
              bind:value={form.genres}
            />
            {@render resetButton('genres')}
          </div>

          <div class="edit-field">
            <label for="edit-moods">Moods, with commas between them</label>
            <input
              type="text"
              id="edit-moods"
              bind:value={form.moods}
            />
            {@render resetButton('moods')}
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
            <button type="submit" class="edit-save" disabled={drafts.some((d) => d.preparing)}>Save</button>
          </div>
        </fieldset>
      </form>
    {/if}
  </div>
</Sheet>
