<script lang="ts">
  let { name, on, disabled = false, onChange }: { name: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void } = $props();
</script>

<label class={['look-own', disabled ? 'off' : '']}>
  <span>{name}</span>
  <input type="checkbox" role="switch" checked={on} {disabled} onchange={(e) => onChange(e.currentTarget.checked)} />
</label>
