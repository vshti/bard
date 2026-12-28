<script lang="ts" generics="T extends string | number | boolean">
  /** One of a few. */
  let { name, value, options, onChange }: { name: string; value: T; options: Array<[T, string]>; onChange: (value: T) => void } = $props();
  const id = $derived(`look-${name.toLowerCase().replace(/[^a-z]+/g, '-')}`);
</script>

<div class="look-row">
  <span class="look-name" {id}>{name}</span>
  <div class="look-group" role="group" aria-labelledby={id}>
    {#each options as [option, label] (option)}
      <button aria-pressed={value === option} onclick={() => onChange(option)}>{label}</button>
    {/each}
  </div>
</div>
