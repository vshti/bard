<script lang="ts">
  /** Plan 4.3: page or voice, at the top of the reader and of the player. Only narrated ebooks have both. */
  import Icon from '../icons/Icon.svelte';

  let { mode, busy = false, onRead, onListen }: { mode: 'read' | 'listen'; busy?: boolean; onRead?: () => void; onListen?: () => void } = $props();
</script>

<div class="read-listen" role="group" aria-label="Read or listen">
  <button aria-pressed={mode === 'read'} onclick={() => mode !== 'read' && onRead?.()}><Icon name="book" size={19} /><span>Read</span></button>
  <button aria-pressed={mode === 'listen'} aria-busy={busy} onclick={() => mode !== 'listen' && onListen?.()}><Icon name="headphones" size={19} /><span>Listen</span></button>
</div>

<style>
  .read-listen {
    display: flex;
    flex: none;
    padding: 0 3px;
    border: 1px solid var(--glass-border);
    border-radius: 22px;
  }

  /* 44 px to the finger, 36 to the eye. */
  .read-listen button {
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 44px;
    min-height: 44px;
    padding: 0 13px 0 10px;
    border: 0;
    background: none;
    color: inherit;
    font-size: 14px;
    font-weight: 600;
    isolation: isolate;
  }

  .read-listen button[aria-pressed='true'] {
    color: var(--read-listen-on, #14121f);
  }

  .read-listen button[aria-pressed='true']::before {
    content: '';
    position: absolute;
    z-index: -1;
    inset: 4px 0;
    border-radius: 18px;
    background: var(--accent);
  }

  @media (max-width: 359px) {
    .read-listen button {
      padding: 0 9px 0 7px;
      gap: 4px;
    }
  }
</style>
