<script lang="ts">
  /** Plan 5: lets Bard into the reader's Hardcover account. They say yes at Hardcover, with a code that shows here. */
  import { tick } from 'svelte';
  import { SignInError, type Hardcover } from '../../../app/hardcover';
  import { whyOf } from '../../hardcoverText';

  let { hardcover }: { hardcover: Hardcover } = $props();

  // It may have begun on another screen, or before Hardcover's page took the place of this one.
  const { connecting } = $derived(hardcover);
  const code = $derived($connecting.isOn ? $connecting.code : null);

  const TEXT = {
    offline: "Hardcover didn't answer. Try again with a connection.",
    denied: 'Bard was not let in at Hardcover.',
    late: 'The code is too old. Connect again for a new one.',
    refused: "Hardcover didn't accept this. Try again later.",
  };

  let here = $state<HTMLElement | null>(null);
  /** What was tapped is gone, and the focus with it. */
  async function focusOn(what: string): Promise<void> {
    await tick();
    if (document.activeElement === document.body) here?.querySelector<HTMLElement>(what)?.focus();
  }

  const problem = $derived.by(() => {
    if ($connecting.isOn || $connecting.problem === undefined) return '';
    const e = $connecting.problem;
    return e instanceof SignInError ? TEXT[e.why] : whyOf(e);
  });

  let had = false;
  $effect(() => {
    if (!!code !== had) void focusOn(code ? 'a' : 'button');
    had = !!code;
  });
</script>

<div bind:this={here}>
{#if code}
  <div class="hc-code">
    <p>Open Hardcover, check that it shows this code, and let Bard in.</p>
    <p class="hc-code-text" aria-label="Code">{code.code}</p>
    <a class="button hc-main" href={code.url} target="_blank" rel="noopener noreferrer">Open Hardcover</a>
    <p class="set-note" role="status">Waiting for your yes. Bard goes on by itself.</p>
    <button onclick={() => void hardcover.cancelConnect()}>Cancel</button>
  </div>
{:else}
  <button class="hc-main" disabled={$connecting.isOn} onclick={() => void hardcover.connect()}>{$connecting.isOn ? 'Connecting…' : 'Connect to Hardcover'}</button>
{/if}
{#if problem}<p class="notice error" role="alert">{problem}</p>{/if}
</div>
