<script lang="ts">
  /** Plan 8: who explains what they read, and the reader's own keys for that. */
  import { AskError, type Explain, type Provider } from '../../app/explain';

  let { explain }: { explain: Explain } = $props();
  const { keys, provider } = $derived(explain);

  const NAMES: Record<Provider, { it: string; from: string; keysAt: string }> = {
    gemini: { it: 'Gemini', from: 'Google', keysAt: 'Google AI Studio' },
    claude: { it: 'Claude', from: 'Anthropic', keysAt: 'the Claude Console' },
  };
  const BOTH: Provider[] = ['gemini', 'claude'];

  /** Null: who is asked. Somebody without a key can be looked at, and isn't asked yet. */
  let looksAt = $state<Provider | null>(null);
  const shown = $derived(looksAt ?? $provider);
  const who = $derived(NAMES[shown]);

  let key = $state('');
  let checking = $state(false);
  let problem = $state('');

  const why = (err: AskError, { it, from, keysAt }: (typeof NAMES)[Provider]): string | undefined =>
    ({
      key: `${from} doesn’t know this key. Copy it once more from ${keysAt}.`,
      offline: `${from} didn’t answer. Try again with a connection.`,
      busy: `${from} is busy. Try again in a minute.`,
      place: `${from} doesn’t offer ${it}’s free plan where you are.`,
      odd: `${from} gave an answer that Bard doesn’t understand. Try again later.`,
    })[err.why as string];

  async function pick(provider: Provider): Promise<void> {
    if (checking || provider === shown) return;
    looksAt = provider;
    key = '';
    problem = '';
    if ($keys[provider]) await explain.use(provider).catch(() => void (problem = 'This device couldn’t keep your choice.'));
  }
  async function save(): Promise<void> {
    const typed = key.replace(/\s+/g, '');
    if (!typed || checking) return;
    checking = true;
    problem = '';
    try {
      // A header takes nothing else; a pasted sentence isn't one either.
      if (!/^[\x21-\x7e]{10,300}$/.test(typed)) throw new AskError('key');
      await explain.setKey(shown, typed);
      key = '';
    } catch (err) {
      problem = (err instanceof AskError && why(err, who)) || 'This device couldn’t keep the key.';
    } finally {
      checking = false;
    }
  }
  async function remove(): Promise<void> {
    problem = '';
    looksAt = shown; // it stays, also when the other one is asked now
    await explain.forgetKey(shown).catch(() => void (problem = 'The key couldn’t be removed.'));
  }
</script>

<section class="set-part">
  <h3>Explain</h3>
  <p class="set-note">Hold a word in an ebook and choose “Explain”: Gemini or Claude tells you what the sentence means and how the story got there, from what you have read so far. When you open an ebook after three weeks or more, “Where was I?” offers the story up to your place.</p>
  <div class="stats-kinds explain-who" role="group" aria-label="Who explains">
    {#each BOTH as p (p)}<button aria-pressed={shown === p} disabled={checking} onclick={() => void pick(p)}>{NAMES[p].it}</button>{/each}
  </div>
  {#if $keys[shown]}
    <div class="set-dict">
      <span class="set-label">Your {who.it} key is on this device</span>
      <button onclick={() => void remove()}>Remove</button>
    </div>
  {:else}
    <form
      class="set-key"
      onsubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label>
        <span>Your {who.it} key</span>
        <input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={key} />
      </label>
      <button type="submit" disabled={checking || !key.trim()}>{checking ? 'Checking…' : 'Save'}</button>
    </form>
    {#if shown !== $provider && $keys[$provider]}<p class="set-note">Until then, {NAMES[$provider].it} answers.</p>{/if}
    {#if shown === 'gemini'}
      <p class="set-note">A key is free: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">make one in Google AI Studio</a>, in a project without billing, so that nothing can be charged. Each device needs it once.</p>
    {:else}
      <p class="set-note"><a href="https://platform.claude.com/settings/keys" target="_blank" rel="noopener noreferrer">Make a key in the Claude Console</a>. Give it a workspace of its own with a low spending limit: then nobody can use up more than that, should the key ever get out. Each device needs it once.</p>
    {/if}
  {/if}
  {#if shown === 'claude'}
    <p class="set-note">Claude costs money, from your API credit: about 5 to 20 US cents for a question or a recap, more the further you are in a book, and a few cents for the notes on a whole book. The story of an earlier book is one question and, if you didn’t read it here, its notes; it is kept.</p>
  {/if}
  <p class="set-note">
    The key stays on this device and is sent only to {who.from}. Each chapter that you finish goes to {who.it} once, for notes; a question goes with the pages before it and some earlier scenes, a recap with the pages before your place. “The story so far”, before you start the next book of a series, sends the whole text of an earlier one once, unless its notes are there already.
    {#if shown === 'gemini'}
      On the free plan Google may use these texts to improve its products, and people there may read them.
    {:else}
      Anthropic says that it doesn’t train its models on these texts unless you allow it, and usually deletes them within 30 days.
    {/if}
  </p>
  {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
</section>
