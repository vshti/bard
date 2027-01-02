<script lang="ts">
  /** This device's Google key as a code for the camera of a new one. */
  import { codeOf, setupAddress, WEBSITE, type KeyKind } from '../../core/setup/code';
  import { pathOf, qrOf } from '../../core/setup/qr';
  import { splitKey } from '../../platform/keyText';
  import { getAppContext } from '../stores/app';
  import Sheet from './Sheet.svelte';

  let { onClose }: { onClose: () => void } = $props();
  const auth = getAppContext()!.auth;
  const kind: KeyKind = auth.inBrowser ? 'app' : 'web';
  const site = kind === 'app' ? WEBSITE : `${location.origin}${import.meta.env.BASE_URL}`;
  let address = $state<string | null | undefined>(undefined);
  let copied = $state('');
  void (async () => {
    const key = splitKey((await auth.keyText?.().catch(() => null)) ?? '');
    const code = key && codeOf({ kind, key });
    address = code ? setupAddress(site, code) : null;
  })();
  const drawn = $derived(address ? pathOf(qrOf(address)) : null);
  async function copy(): Promise<void> {
    copied = await navigator.clipboard.writeText(address!).then(() => 'Copied. Open it on the other device.', () => 'Bard couldn’t copy it. Try again.');
  }
</script>

<Sheet open title="Set up another device" {onClose}>
  {#if drawn}
    <ol class="code-steps">
      {#if kind === 'app'}
        <li>Point the camera of your new Android phone or tablet at this code, and open the page that it finds.</li>
        <li>Tap “Open the Bard app” there. Without the app yet, it leads to it first.</li>
      {:else}
        <li>Point the camera of your iPad, iPhone or other device at this code, and open the page that it finds.</li>
        <li>Bard’s website opens with your key filled in.</li>
      {/if}
      <li>Sign in with Google. Your library, places and settings come by themselves.</li>
    </ol>
    <svg class="code" viewBox={`0 0 ${drawn.size} ${drawn.size}`} role="img" aria-label="QR code with your Google key" shape-rendering="crispEdges"><rect width={drawn.size} height={drawn.size} fill="#fff" /><path d={drawn.path} fill="#000" /></svg>
    <p class="code-note">It holds your Google key, but not your sign-in: nobody gets to your books with it alone. Show it only to your own devices all the same.{kind === 'app' ? '' : ' It is for Bard’s website. The Android and Windows apps take another key.'}</p>
    <button onclick={() => void copy()}>Copy as a link</button>
    <p class="code-note" role="status">{copied}</p>
  {:else if address === null}
    <p class="code-note" role="alert">Bard can’t make a code of this key. “Copy key” works all the same.</p>
  {/if}
</Sheet>

<style>
  .code-steps {
    margin: 0 0 14px;
    padding-left: 1.3em;
    line-height: 1.5;
  }
  .code {
    display: block;
    width: min(100%, 300px);
    margin: 0 auto 14px;
    border-radius: 8px;
  }
  .code-note {
    margin: 0 0 12px;
    color: var(--text-dim);
    font-size: 14px;
    line-height: 1.45;
  }
</style>
