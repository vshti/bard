<script lang="ts">
  /** Plan 5: lets Bard into the reader's Hardcover account. They say yes at Hardcover, with a code that shows here. */
  import { onDestroy, tick } from 'svelte';
  import { SignInError, type Hardcover, type SignInCode } from '../../../app/hardcover';
  import { whyOf } from '../../hardcoverText';

  let { hardcover }: { hardcover: Hardcover } = $props();

  let code = $state.raw<SignInCode | null>(null);
  let running = $state.raw<AbortController | null>(null);
  let problem = $state('');

  const TEXT = {
    offline: "Hardcover didn't answer. Try again with a connection.",
    denied: 'Bard was not let in at Hardcover.',
    late: 'The code is too old. Connect again for a new one.',
    refused: "Hardcover didn't accept this. Try again later.",
  };

  onDestroy(() => running?.abort());

  let here = $state<HTMLElement | null>(null);
  /** What was tapped is gone, and the focus with it. */
  async function focusOn(what: string): Promise<void> {
    await tick();
    if (document.activeElement === document.body) here?.querySelector<HTMLElement>(what)?.focus();
  }

  async function connect(): Promise<void> {
    const mine = (running = new AbortController());
    problem = '';
    try {
      await hardcover.connect((c) => ((code = c), void focusOn('a')), mine.signal);
    } catch (e) {
      if (!mine.signal.aborted) problem = e instanceof SignInError ? TEXT[e.why] : whyOf(e);
    } finally {
      code = null;
      running = null;
      void focusOn('button');
    }
  }
</script>

<div bind:this={here}>
{#if code}
  <div class="hc-code">
    <p>Open Hardcover, check that it shows this code, and let Bard in.</p>
    <p class="hc-code-text" aria-label="Code">{code.code}</p>
    <a class="button hc-main" href={code.url} target="_blank" rel="noopener noreferrer">Open Hardcover</a>
    <p class="set-note" role="status">Waiting for your yes. Bard goes on by itself.</p>
    <button onclick={() => running?.abort()}>Cancel</button>
  </div>
{:else}
  <button class="hc-main" disabled={!!running} onclick={() => void connect()}>{running ? 'Connecting…' : 'Connect to Hardcover'}</button>
{/if}
{#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
</div>
