<script lang="ts">
  // Bard mode's small player, in a window that can be seen through (`tray.rs`).
  import { onMount } from 'svelte';
  import DeskBard from '../../../ui/bard/DeskBard.svelte';
  import type { TrayAsk, TrayNow } from '../../types';
  import type { Shell } from '../bridge';
  import { callBard } from './line';

  let { shell }: { shell: Pick<Shell, 'actOnWindow' | 'showBard'> } = $props();
  let now = $state<TrayNow | null>(null);
  let ask: (a: TrayAsk) => void = () => {};
  onMount(() => {
    const line = callBard((n) => (now = n));
    ask = line.ask;
    return line.stop;
  });
</script>

<DeskBard {now} ask={(a) => ask(a)} onWindow={(act) => void shell.actOnWindow(act)} onOpen={() => void shell.showBard()} />

<style>
  :global(html, body, #app) { height: 100%; overflow: hidden; scrollbar-gutter: auto; background: transparent; }
</style>
