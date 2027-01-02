<script lang="ts">
  /** Plan 4.4: what a held word means. */
  import type { Dictionary } from '../../app/dictionary';
  import type { Article, Entry } from '../../core/dictionary/wikimedia';
  import { googleFor } from '../../core/dictionary/words';
  import Sheet from '../components/Sheet.svelte';
  import { inSentence } from '../linked';

  let {
    open,
    word,
    language,
    asked,
    dictionary,
    onListen = undefined,
    onExplain = undefined,
    onSearch = undefined,
    other = undefined,
    pictureFirst = false,
    onPicture,
    onClose,
  }: {
    open: boolean;
    word: string;
    language: string;
    /** Another one each time that a word is asked for, also when it is the same word. */
    asked: unknown;
    dictionary: Dictionary;
    /** In a narrated book, for a word of its text. */
    onListen?: () => void;
    /** Plan 8: its sentence, for a word of the text. */
    onExplain?: () => void;
    /** Where Google can lie over the page; else it opens as a page of its own. */
    onSearch?: () => void;
    /** Another screen of the listener's, with colours. `byItself`: this one has none, so the picture goes there at once. */
    other?: { name: string; byItself: boolean; show(): boolean } | null;
    /** The word came from an e-ink screen, for its picture. */
    pictureFirst?: boolean;
    onPicture: (src: string, alt: string) => void;
    onClose: () => void;
  } = $props();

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
    void asked;
    if (!word) return;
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

  /** The asking that the other screen has shown. */
  let shownOf = $state.raw<unknown>(null);
  const isThere = $derived(shownOf === asked);
  const showThere = (): void => void (other?.show() && (shownOf = asked));
  // Also when the other one is only found while the word is open.
  $effect(() => {
    if (open && word && article?.picture && other?.byItself && !isThere) showThere();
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

{#snippet about(article: Article)}
  <section class={['word-article', { first: pictureFirst }]} aria-label={`Wikipedia: ${article.title}`}>
    {#if article.picture && !noPicture}
      <button class="word-picture" aria-label={`Picture: ${article.title}`} onclick={() => article.picture && onPicture(article.picture, article.title)}>
        <img crossorigin="anonymous" referrerpolicy="no-referrer" src={article.picture} alt="" onerror={() => (noPicture = true)} />
        <span class="word-name"><b>{article.title}</b>{#if article.about}<span>{article.about}</span>{/if}</span>
      </button>
    {:else}
      <p class="word-name"><b>{article.title}</b>{#if article.about}<span>{article.about}</span>{/if}</p>
    {/if}
    {#if article.text}<p class="word-intro">{article.text}</p>{/if}
    <p class="word-source"><a href={article.page} target="_blank" rel="noopener noreferrer">Wikipedia</a> ({@render licence()})</p>
  </section>
{/snippet}

<Sheet {open} title={word} {onClose}>
  <div class="word">
    <div class="word-does">
      {#if onExplain}<button class="reader-strong" onclick={onExplain}>Explain</button>{/if}
      {#if onListen}<button class={onExplain ? 'word-google' : 'reader-strong'} onclick={onListen}>Listen from here</button>{/if}
      {#if onSearch}<button class="word-google" onclick={onSearch}>Search Google</button>
      {:else}<a class="word-google" href={googleFor(word)} target="_blank" rel="noopener noreferrer">Search Google</a>{/if}
      {#if other && !isThere}<button class="word-google" onclick={showThere}>Show on {inSentence(other.name)}</button>{/if}
    </div>
    {#if other && isThere}<p class="reader-note" role="status">It is on {inSentence(other.name)} now{article?.picture ? ', with its picture in colour' : ''}.</p>{/if}
    {#if pictureFirst && article}{@render about(article)}{/if}
    {#each found as entry, i (i)}{@render meanings(entry, entry.word !== word)}{/each}
    <p class="reader-note word-status" role="status">{status}{#if found.length}<span class="visually-hidden">Found.</span>{/if}</p>
    {#if online.state === 'silent' || online.state === 'offline'}
      <button class="word-again" onclick={() => tries++}>Try again</button>
    {/if}
    {#if found[0]}
      <p class="word-source"><a href={found[0].url} target="_blank" rel="noopener noreferrer">Wiktionary</a> ({@render licence()})</p>
    {/if}
    {#if !pictureFirst && article}{@render about(article)}{/if}
    {#each own ?? [] as entry, i (i)}
      <section class="word-own">
        <h3 class="reader-group">{entry.source}{entry.word === word ? '' : `: ${entry.word}`}</h3>
        {@render meanings(entry, false)}
      </section>
    {/each}
  </div>
</Sheet>
