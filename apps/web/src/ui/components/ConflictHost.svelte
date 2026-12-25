<script lang="ts">
  // Plan 1.1 Task 3 (findings #6, #20): the other-device / conflict prompt,
  // rendered once at the app root so it is modal over every screen. There is
  // no dismiss path: the user must choose, and every choice goes through
  // `controller.choose` (plan 1.2 Task 2), which owns the decision, so speed
  // and finished state come along and the prompt closes.
  import ConflictPrompt from './ConflictPrompt.svelte';
  import { getAppContext, openResult, type ConflictEntry } from '../stores/app';

  const ctx = getAppContext();
  /** One answer per prompt: the prompt stays up until `choose` finishes. */
  let busy = false;

  async function once(fn: () => Promise<void>): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      await fn();
    } catch {
      // Not stored: the question is up again. Not loaded: the player has no place, and the screens say so.
    } finally {
      busy = false;
    }
  }

  async function resumeThere(): Promise<void> {
    const r = $openResult;
    const token = ctx?.controller.decisionToken() ?? undefined;
    if (r?.kind === 'other-device') await ctx?.controller.choose(r.remote, token);
  }

  async function stayHere(): Promise<void> {
    const r = $openResult;
    if (r?.kind !== 'other-device') return;
    // No local record: start of the book, at the speed already set.
    const token = ctx?.controller.decisionToken() ?? undefined;
    await ctx?.controller.choose(r.local ?? { bookPositionMs: 0 }, token);
  }

  async function resolveEntry(entry: ConflictEntry): Promise<void> {
    await ctx?.services.chooseConflict(entry);
  }
</script>

{#if $openResult}
  <ConflictPrompt
    result={$openResult}
    onResume={() => void once(resumeThere)}
    onStay={() => void once(stayHere)}
    onResolve={(e) => void once(() => resolveEntry(e))}
  />
{/if}
