<script lang="ts">
  /** Plan 4.4: what a held word means. */
  import type { Dictionary } from '../../app/dictionary';
  import type { Entry, Picture } from '../../core/dictionary/wikimedia';
  import Sheet from '../components/Sheet.svelte';

  let {
    open,
    word,
    language,
    asked,
    dictionary,
    onListen = undefined,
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
    onPicture: (src: string, alt: string) => void;
    onClose: () => void;
  } = $props();

  type Online = { state: 'asking' | 'off' | 'offline' | 'silent' } | { state: 'here'; entries: Entry[] };
  let own = $state.raw<Entry[] | null>(null);
  let online = $state.raw<Online>({ state: 'asking' });
  let picture = $state.raw<Picture | null>(null);
  let tries = $state(0);

  /** Of the word whose answers are here: another layer may have come between. */
  $effect(() => {
    void tries;
    void asked;
    if (!word) return;
    own = null;
    online = { state: 'asking' };
    picture = null;
    const stop = new AbortController();
    const { signal } = stop;
    const answers = dictionary.lookUp(word, language, signal);
    void answers.own.then((entries) => signal.aborted || (own = entries));
    void answers.picture.then((p) => signal.aborted || (picture = p));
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

<Sheet {open} title={word} {onClose}>
  <div class="word">
    {#if onListen}<button class="reader-strong word-listen" onclick={onListen}>Listen from here</button>{/if}
    {#if picture}
      <button class="word-picture" aria-label={`Picture: ${picture.title}`} onclick={() => picture && onPicture(picture.url, picture.title)}>
        <img crossorigin="anonymous" referrerpolicy="no-referrer" src={picture.url} alt="" onerror={() => (picture = null)} />
      </button>
    {/if}
    {#each found as entry, i (i)}{@render meanings(entry, entry.word !== word)}{/each}
    <p class="reader-note word-status" role="status">{status}{#if found.length}<span class="visually-hidden">Found.</span>{/if}</p>
    {#if online.state === 'silent' || online.state === 'offline'}
      <button class="word-again" onclick={() => tries++}>Try again</button>
    {/if}
    {#each own ?? [] as entry, i (i)}
      <section class="word-own">
        <h3 class="reader-group">{entry.source}{entry.word === word ? '' : `: ${entry.word}`}</h3>
        {@render meanings(entry, false)}
      </section>
    {/each}
    {#if found[0]}
      <p class="word-source">
        From <a href={found[0].url} target="_blank" rel="noopener noreferrer">Wiktionary</a>{#if picture}, picture from
          <a href={picture.page} target="_blank" rel="noopener noreferrer">Wikipedia: {picture.title}</a>{/if}.
        Text under <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA</a>.
      </p>
    {/if}
  </div>
</Sheet>
