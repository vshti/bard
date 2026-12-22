<script lang="ts">
  // Plan 1.3 Task 7: a transient confirmation (e.g. "Bookmark added").
  // role="status" so assistive tech hears it without interrupting; the
  // parent clears the message, this component only schedules the clear.
  // The element is always there, or some screen readers miss the message;
  // empty it has no size (`.toast-idle`).
  let {
    message,
    onClear = undefined,
    class: cls = '',
  }: {
    message: string;
    onClear?: () => void;
    class?: string;
  } = $props();

  $effect(() => {
    if (message === '') return;
    const timer = setTimeout(() => onClear?.(), 2600);
    return () => clearTimeout(timer);
  });
</script>

<div class={message === '' ? 'toast-idle' : ['toast', cls].join(' ')} role="status">{message}</div>