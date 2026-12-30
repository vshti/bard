<script lang="ts">
  /** Plan 9: how Bard counts, in words. */
  import Sheet from '../Sheet.svelte';

  let { open, onClose }: { open: boolean; onClose: () => void } = $props();

  const RULES: Array<[string, string]> = [
    ['Listening is when the voice plays', 'Also while the page is open. Real time counts: an hour of book at 1.25× is 48 minutes.'],
    ['Reading is when you turn pages', 'A page flicked past doesn’t count. A page left lying counts for as long as it could take to read, no longer.'],
    ['The percentages go by the text', 'Each passage counts once, for the way you went through it first. So listened, read and skipped add up to 100%.'],
    ['Parts Bard didn’t see', 'Skipped pages, and what came before counting. You can say roughly how much of them you listened to and read. The percentages then say “about”, and no time is added.'],
    ['Going back', 'Time counts again, the percentage doesn’t. What was read and heard shows as “both ways”.'],
    ['Fell asleep?', 'If you go back to where you dozed off, the part you slept through is taken out again.'],
    ['Late nights', 'A day ends at 4 AM, so reading past midnight stays with the evening.'],
    ['Two devices', 'Each keeps its own list, and Bard adds them up. The same minutes on two devices count once.'],
    ['Hidden books', 'Their time counts, their names don’t show.'],
    ['Reset progress', 'What you did stays. The book starts a second round of its own.'],
  ];
</script>

<Sheet {open} side title="How Bard counts" {onClose}>
  <dl class="stats-rules">{#each RULES as [name, text] (name)}<dt>{name}</dt><dd>{text}</dd>{/each}</dl>
</Sheet>
