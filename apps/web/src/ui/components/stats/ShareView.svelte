<script lang="ts">
  /** Plan 9: how much of a narrated ebook was listened to and read, in numbers and along the book. */
  import { dayText, markAt, timesText, type BookStats, type Mark, shareIsOf } from '../../bookStats';
  import type { Share } from '../../../core/stats/sums';

  let { stats, share, marks = [], tapped = $bindable('') }: { stats: BookStats; share: Share; marks?: Mark[]; tapped?: string } = $props();

  const ROWS = 4;
  const row = $derived(share.length / ROWS);
  const about = $derived(share.guess ? 'about ' : '');

  interface Block { left: number; width: number; kind: string }
  function blocks(i: number): Block[] {
    const [start, end] = [i * row, (i + 1) * row];
    const out: Block[] = [];
    const add = (from: number, to: number, kind: string): void => {
      const [a, z] = [Math.max(from, start), Math.min(to, end)];
      if (z > a) out.push({ left: ((a - start) / row) * 100, width: ((z - a) / row) * 100, kind });
    };
    for (const g of share.gaps) add(g.from, g.to, share.guess || !g.isSkipped ? 'unseen' : 'skipped');
    for (const p of share.pieces) add(p.from, p.to, p.way === 'L' ? 'heard' : 'read');
    for (const p of share.again) add(p.from, p.to, p.way === 'L' ? 'heard again' : 'read again');
    return out;
  }
  const ticks = (i: number): number[] => marks.map((m) => (m.at - i * row) / row).filter((x) => x > 0.004 && x < 1).map((x) => x * 100);
  const isHere = (i: number): boolean => !stats.isFinished && share.reached >= i * row && share.reached < (i + 1) * row;
  const keys = $derived(
    [
      ['heard', 'Listened', share.pieces.some((p) => p.way === 'L')],
      ['read', 'Read', share.pieces.some((p) => p.way === 'R')],
      ['skipped', 'Skipped', !share.guess && share.skipped >= 0.2],
      ['unseen', share.guess ? 'By your estimate' : 'Not counted', share.guess ? share.gaps.length > 0 : share.unseen >= 0.2],
      ['rest', 'Still to come', !stats.isFinished && share.reached < share.length * 0.998],
    ].filter(([, , isThere]) => isThere) as Array<[string, string, boolean]>,
  );
  const inRow = (i: number): string => {
    const [start, end] = [i * row, (i + 1) * row];
    const part = (way: 'L' | 'R'): number => Math.round((share.pieces.reduce((sum, p) => sum + (p.way === way ? Math.max(0, Math.min(p.to, end) - Math.max(p.from, start)) : 0), 0) / row) * 100);
    return `${i * 25}% to ${(i + 1) * 25}% of the book: ${part('L')}% listened, ${part('R')}% read`;
  };

  /** What was done where a finger points. From the keyboard, what the whole line says. */
  function tap(e: MouseEvent, i: number): void {
    if (e.detail === 0) return void (tapped = `${inRow(i)}.`);
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const unit = (i + (e.clientX - box.left) / box.width) * row;
    const where = markAt(marks, unit)?.title ?? `At ${Math.floor((unit / share.length) * 100)}%`;
    const here = stats.list.filter((s) => unit >= s.from && unit < s.to);
    const gap = share.gaps.find((g) => unit >= g.from && unit < g.to);
    const what =
      here.length > 0 ? here.slice(0, 4).map((s) => `${s.way === 'L' ? 'listened' : 'read'} on ${dayText(s.at)}, ${timesText(s.at, s.at + s.secs)}`).join(', then ')
      : gap ? (gap.isSkipped ? 'skipped' : 'not counted')
      : unit >= share.reached && !stats.isFinished ? 'still to come'
      : 'pages without anything to count';
    tapped = `${where}: ${what}.`;
  }
</script>

<p class="stat-of">{shareIsOf(stats)}</p>
<div class="stat-big">
  <p><b>{#if about}<small>{about}</small>{/if}{share.listened}%</b><span><i class="stat-key heard"></i>listened</span></p>
  <p><b>{#if about}<small>{about}</small>{/if}{share.read}%</b><span><i class="stat-key read"></i>read</span></p>
</div>
<div class="stat-lines" data-no-drag>
  {#each { length: ROWS }, i (i)}
    <span class="stat-line-name">{i * 25}%</span>
    <button class="stat-line" aria-label={inRow(i)} onclick={(e) => tap(e, i)}>
      {#each blocks(i) as b, n (n)}<i class={b.kind} style:left={`${b.left}%`} style:width={`${b.width}%`}></i>{/each}
      {#each ticks(i) as x (x)}<u style:left={`${x}%`}></u>{/each}
      {#if isHere(i)}<span class="stat-here" style:left={`${((share.reached - i * row) / row) * 100}%`}></span>{/if}
    </button>
  {/each}
</div>
<ul class="stat-keys">
  {#each keys as [kind, name] (kind)}<li><i class={['stat-key', kind]}></i>{name}</li>{/each}
</ul>
<p class="stat-note" role="status">{tapped || 'Tap the book to see what you did where.'}</p>
