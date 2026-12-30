<script lang="ts">
  // Bard mode: what somebody says, over their head. Never read out: it is only part of the picture.
  let { text, small = false, lean = 0 }: { text: string; small?: boolean; /** -1 to 1: it leans away from an edge. */ lean?: number } = $props();
</script>

<span class={['say', small && 'small']} style:--lean={lean}><span>{text}</span></span>

<style>
  .say {
    position: absolute;
    bottom: calc(100% + 4px);
    left: 50%;
    width: max-content;
    max-width: 190px;
    translate: calc(-50% + var(--lean) * 38%) 0;
    transform-origin: calc(50% - var(--lean) * 38%) 100%;
    padding: 5px 11px 6px;
    border-radius: 14px;
    background: #fff3da;
    color: #3a2430;
    font: 600 12.5px/1.25 Georgia, 'Times New Roman', serif;
    text-align: center;
    box-shadow: 0 3px 0 rgba(20, 10, 24, 0.35);
    animation: say 0.32s cubic-bezier(0.3, 1.7, 0.5, 1);
    pointer-events: none;
    z-index: 3;
  }
  .say::after {
    content: '';
    position: absolute;
    top: calc(100% - 3px);
    left: calc(50% - var(--lean) * 38% - 5px);
    border: 6px solid transparent;
    border-top: 9px solid #fff3da;
    border-bottom: 0;
  }
  .small { padding: 3px 8px 4px; font-size: 11px; max-width: 128px; border-radius: 11px; }
  @keyframes say { from { transform: scale(0.2) translateY(30%); opacity: 0; } }
</style>
