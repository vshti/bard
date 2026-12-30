<script lang="ts">
  import { untrack } from 'svelte';
  /** Plan 4.4: what a held word means. Plan 6.3: for a name, where it came up before. */
  import type { Dictionary } from '../../app/dictionary';
  import type { Article, Entry } from '../../core/dictionary/wikimedia';
  import { googleFor, languageOf } from '../../core/dictionary/words';
  import type { Mention } from '../../core/reading/lookBack';
  import Sheet from '../components/Sheet.svelte';
  import { MOST_SHOWN, type MentionsState } from './mentions';

  let {
    open,
    word,
    language,
    asked,
    dictionary,
    mentions = undefined,
    groupOf = undefined,
    pageOf = undefined,
    onMention = undefined,
    onListen = undefined,
    onSearch = undefined,
    onPicture,
    onClose,
  }: {
    open: boolean;
    word: string;
    language: string;
    /** Another one each time that a word is asked for, also when it is the same word. */
    asked: unknown;
    dictionary: Dictionary;
    /** Of a word that was held in the text. */
    mentions?: MentionsState;
    /** The name of the part of the book that it is in. */
    groupOf?: (m: Mention) => string;
    pageOf?: (m: Mention) => number;
    onMention?: (m: Mention) => void;
    /** In a narrated book, for a word of its text. */
    onListen?: () => void;
    /** Where Google can lie over the page; else it opens as a page of its own. */
    onSearch?: () => void;
    onPicture: (src: string, alt: string) => void;
    onClose: () => void;
  } = $props();

  type Tab = 'book' | 'dictionary';
  /** So long the dictionary waits to hear whether it is a name. */
  const UNSURE_MS = 700;
  /** It changes with the word alone. */
  const which = $derived(asked);
  let chosen = $state<Tab | null>(null);
  $effect.pre(() => {
    void which;
    chosen = null;
  });
  const isUnsure = $derived(mentions?.state === 'unsure');
  $effect(() => {
    void which;
    if (!open || !isUnsure) return;
    const timer = setTimeout(() => (chosen ??= 'dictionary'), UNSURE_MS);
    return () => clearTimeout(timer);
  });
  const isName = $derived(!!mentions && (mentions.state === 'searching' || mentions.state === 'done'));
  /** German writes every noun with a capital. */
  const isUsual = $derived(!['de', 'lb', 'gsw', 'nds'].includes(languageOf(language)));
  /** Null: it isn't clear yet. */
  const tab = $derived<Tab | null>(isName ? (chosen ?? (isUsual ? 'book' : 'dictionary')) : isUnsure && isUsual ? chosen : 'dictionary');
  /** Wikipedia can tell how a book ends: it isn't asked about a name before its tab is opened. */
  let asks = $state(false);
  $effect.pre(() => {
    void which;
    asks = untrack(() => tab) === 'dictionary';
  });
  $effect.pre(() => {
    if (tab === 'dictionary') asks = true;
  });

  const groups = $derived.by(() => {
    const out: Array<{ name: string; list: Mention[] }> = [];
    for (const m of mentions?.found ?? []) {
      const name = groupOf?.(m) ?? '';
      if (out.at(-1)?.name !== name) out.push({ name, list: [] });
      out.at(-1)!.list.push(m);
    }
    return out;
  });
  const bookStatus = $derived.by(() => {
    if (!mentions || mentions.state !== 'done') return 'Looking through what you have read…';
    const { count, notHere } = mentions;
    const found = count === 0 ? "This name hasn't come up before in what you have read" : count > MOST_SHOWN ? `The first ${MOST_SHOWN} of ${count} places up to here` : `${count} ${count === 1 ? 'place' : 'places'} up to here`;
    const left = notHere === 0 ? '' : `${notHere === 1 ? "1 chapter isn't" : `${notHere} chapters aren't`} on this device yet and couldn't be searched`;
    return [found, left].filter(Boolean).join('. ');
  });

  const TABS: Array<[Tab, string]> = [['book', 'In this book'], ['dictionary', 'Dictionary']];
  function onTabKey(e: KeyboardEvent): void {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    chosen = tab === 'book' ? 'dictionary' : 'book';
    (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="tab"]')[chosen === 'book' ? 0 : 1]?.focus();
  }

  type Online = { state: 'asking' | 'off' | 'offline' | 'silent' } | { state: 'here'; entries: Entry[] };
  let own = $state.raw<Entry[] | null>(null);
  let online = $state.raw<Online>({ state: 'asking' });
  let article = $state.raw<Article | null>(null);
  /** It can't be shown. */
  let noPicture = $state(false);
  let tries = $state(0);

  /** Of the word whose answers are here: another layer may have come between. */
  $effect(() => {
    void tries;
    void which;
    if (!word) return;
    if (!asks) return;
    own = null;
    online = { state: 'asking' };
    article = null;
    noPicture = false;
    const stop = new AbortController();
    const { signal } = stop;
    const answers = dictionary.lookUp(word, language, signal);
    void answers.own.then((entries) => signal.aborted || (own = entries));
    void answers.article.then((a) => signal.aborted || (article = a));
    answers.online.then(
      (entries) => signal.aborted || (online = entries ? { state: 'here', entries } : { state: 'off' }),
      () => signal.aborted || (online = { state: navigator.onLine === false ? 'offline' : 'silent' }),
    );
    return () => stop.abort();
  });

  const found = $derived(online.state === 'here' ? online.entries : []);
  const hasOwn = $derived(!!own?.length);
  const status = $derived.by(() => {
    if (online.state === 'asking') return 'Looking it up…';
    if (online.state === 'here') return found.length ? '' : `Wiktionary doesn't know “${word}”.`;
    if (online.state === 'offline') return hasOwn ? '' : 'Wiktionary needs a connection.';
    if (online.state === 'silent') return "Wiktionary didn't answer.";
    return own && !hasOwn ? 'Looking words up online is off. You can turn it on in Settings.' : '';
  });
</script>

{#snippet meanings(entry: Entry, title: boolean)}
  {#if title}<h3 class="reader-group">{entry.word}</h3>{/if}
  {#each entry.meanings as meaning, m (m)}
    {#if meaning.kind}<p class="word-kind">{meaning.kind}{entry.language && entry.language !== 'English' ? `, ${entry.language}` : ''}</p>{/if}
    <ol class={['word-texts', meaning.texts.length === 1 ? 'single' : '']}>
      {#each meaning.texts as { text, example }, t (t)}
        <li>{text}{#if example}<span class="word-example">{example}</span>{/if}</li>
      {/each}
    </ol>
    {#if meaning.more}<p class="word-more">{meaning.more} more at Wiktionary</p>{/if}
  {/each}
{/snippet}

{#snippet licence()}<a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA</a>{/snippet}

<Sheet {open} title={word} {onClose}>
  <div class="word">
    <div class="word-does">
      {#if onListen}<button class="reader-strong" onclick={onListen}>Listen from here</button>{/if}
      {#if onSearch}<button class="word-google" onclick={onSearch}>Search Google</button>
      {:else}<a class="word-google" href={googleFor(word)} target="_blank" rel="noopener noreferrer">Search Google</a>{/if}
    </div>
    {#if isName}
      <div class="sheet-tabs" role="tablist" tabindex="-1" aria-label={word} onkeydown={onTabKey}>
        {#each TABS as [id, name] (id)}
          <button role="tab" id={`word-tab-${id}`} aria-selected={tab === id} aria-controls="word-panel" tabindex={tab === id ? 0 : -1} onclick={() => (chosen = id)}>{name}</button>
        {/each}
      </div>
    {/if}
    <div role={isName ? 'tabpanel' : undefined} id="word-panel" aria-labelledby={isName ? `word-tab-${tab}` : undefined}>
    {#if tab !== 'dictionary'}
      <p class="reader-note word-status" role="status">{tab ? bookStatus : 'Looking it up…'}</p>
      {#each tab ? groups : [] as group, g (g)}
        <h3 class="reader-group">{group.name}</h3>
        <ul class="reader-rows">
          {#each group.list as m, i (i)}
            <li>
              <button class="reader-row reader-hit word-mention" onclick={() => onMention?.(m)}>
                <span class="reader-row-name">{m.before}<b>{m.name}</b>{m.after}</span>
                <span class="reader-row-page">{pageOf?.(m)}</span>
              </button>
            </li>
          {/each}
        </ul>
      {/each}
    {:else}
    {#each found as entry, i (i)}{@render meanings(entry, entry.word !== word)}{/each}
    <p class="reader-note word-status" role="status">{status}{#if found.length}<span class="visually-hidden">Found.</span>{/if}</p>
    {#if online.state === 'silent' || online.state === 'offline'}
      <button class="word-again" onclick={() => tries++}>Try again</button>
    {/if}
    {#if found[0]}
      <p class="word-source"><a href={found[0].url} target="_blank" rel="noopener noreferrer">Wiktionary</a> ({@render licence()})</p>
    {/if}
    {#if article}
      <section class="word-article" aria-label={`Wikipedia: ${article.title}`}>
        {#if article.picture && !noPicture}
          <button class="word-picture" aria-label={`Picture: ${article.title}`} onclick={() => article?.picture && onPicture(article.picture, article.title)}>
            <img crossorigin="anonymous" referrerpolicy="no-referrer" src={article.picture} alt="" onerror={() => (noPicture = true)} />
            <span class="word-name"><b>{article.title}</b>{#if article.about}<span>{article.about}</span>{/if}</span>
          </button>
        {:else}
          <p class="word-name"><b>{article.title}</b>{#if article.about}<span>{article.about}</span>{/if}</p>
        {/if}
        {#if article.text}<p class="word-intro">{article.text}</p>{/if}
        <p class="word-source"><a href={article.page} target="_blank" rel="noopener noreferrer">Wikipedia</a> ({@render licence()})</p>
      </section>
    {/if}
    {#each own ?? [] as entry, i (i)}
      <section class="word-own">
        <h3 class="reader-group">{entry.source}{entry.word === word ? '' : `: ${entry.word}`}</h3>
        {@render meanings(entry, false)}
      </section>
    {/each}
    {/if}
    </div>
  </div>
</Sheet>
