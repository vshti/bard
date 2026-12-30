<script lang="ts">
  /** Plan 8: the reader's own Gemini key, for explaining what they read. */
  import { GeminiError, type Explain } from '../../app/explain';

  let { explain }: { explain: Explain } = $props();
  const { hasKey } = $derived(explain);

  let key = $state('');
  let checking = $state(false);
  let problem = $state('');

  const WHY: Partial<Record<GeminiError['why'], string>> = {
    key: 'Google doesn’t know this key. Copy it once more from Google AI Studio.',
    offline: 'Google didn’t answer. Try again with a connection.',
    busy: 'Google is busy. Try again in a minute.',
    place: 'Google doesn’t offer Gemini’s free plan where you are.',
    odd: 'Google gave an answer that Bard doesn’t understand. Try again later.',
  };

  async function save(): Promise<void> {
    const typed = key.replace(/\s+/g, '');
    if (!typed || checking) return;
    checking = true;
    problem = '';
    try {
      // A header takes nothing else; a pasted sentence isn't one either.
      if (!/^[\x21-\x7e]{10,300}$/.test(typed)) throw new GeminiError('key');
      await explain.setKey(typed);
      key = '';
    } catch (err) {
      problem = (err instanceof GeminiError && WHY[err.why]) || 'This device couldn’t keep the key.';
    } finally {
      checking = false;
    }
  }
  async function remove(): Promise<void> {
    problem = '';
    await explain.forgetKey().catch(() => void (problem = 'The key couldn’t be removed.'));
  }
</script>

<section class="set-part">
  <h3>Explain</h3>
  <p class="set-note">Hold a word in an ebook and choose “Explain”: Google’s Gemini tells you what the sentence means and how the story got there, from what you have read so far.</p>
  {#if $hasKey}
    <div class="set-dict">
      <span class="set-label">Your Gemini key is on this device</span>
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
        <span>Your Gemini key</span>
        <input type="password" autocomplete="off" autocapitalize="off" spellcheck="false" bind:value={key} />
      </label>
      <button type="submit" disabled={checking || !key.trim()}>{checking ? 'Checking…' : 'Save'}</button>
    </form>
    <p class="set-note">A key is free: <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">make one in Google AI Studio</a>, in a project without billing, so that nothing can be charged. Each device needs it once.</p>
  {/if}
  <p class="set-note">The key stays on this device and is sent only to Google. Each chapter that you finish goes to Gemini once, for notes; a question goes with the pages before it and some earlier scenes. On the free plan Google may use these texts to improve its products, and people there may read them.</p>
  {#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
</section>
