// @vitest-environment jsdom
/** Plan 2.3: the small player at the tray: what it hears of the open book, and what it can ask for. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import { doForTray, trayNow } from '../../src/ui/tray';
import { serveTray } from '../../src/platform/tauri/tray/line';
import TrayPlayer from '../../src/platform/tauri/tray/TrayPlayer.svelte';
import { controllerState, DEFAULT_SETTINGS, indexEntries, library, settings } from '../../src/ui/stores/app';

/** As the browser's: everyone on the line hears it but the one who speaks. */
const lines = new Set<FakeLine>();
class FakeLine {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    lines.add(this);
  }
  postMessage(data: unknown): void {
    for (const l of lines) if (l !== this && l.name === this.name) l.onmessage?.({ data: structuredClone(data) });
  }
  close(): void {
    lines.delete(this);
  }
}

const controller = { togglePlay: vi.fn(async () => {}), skip: vi.fn(async () => {}), seekBook: vi.fn(async () => {}), setSleepTimer: vi.fn() };
const shell = { actOnWindow: vi.fn(async () => {}), showBard: vi.fn(async () => {}) };
const play = (over: object = {}) =>
  controllerState.set({ bookId: 'b', bookMs: 130_000, totalMs: 300_000, chapterIndex: 1, playing: true, speed: 1, sleep: null, sleepRemainingMs: null, awaitingDecision: false, ...over } as never);
let stop: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('BroadcastChannel', FakeLine);
  library.set({ books: { b: { id: 'b', title: 'Emma', seriesIds: [], files: [], pdfs: [] } }, series: {} } as never);
  indexEntries.set({ b: { chapters: [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: 100_000 }] } } as never);
  settings.set({ ...DEFAULT_SETTINGS, skipBackMs: 10_000, skipForwardMs: 30_000 });
  controllerState.set(null);
  stop = serveTray(trayNow, (ask) => doForTray({ controller } as never, ask));
});
afterEach(() => {
  cleanup();
  stop();
  lines.clear();
  vi.unstubAllGlobals();
});

it('shows the chapter that plays, and its buttons and the line reach the book', async () => {
  play();
  render(TrayPlayer, { shell });
  expect(await screen.findByText('Two')).toBeTruthy();
  expect(screen.getByText('Emma')).toBeTruthy();
  const line = screen.getByRole<HTMLInputElement>('slider');
  expect(line.value).toBe('30000');
  await fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Skip back 10 seconds' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Skip forward 30 seconds' }));
  expect(controller.togglePlay).toHaveBeenCalledOnce();
  expect(controller.skip.mock.calls).toEqual([[-10_000], [30_000]]);
  await fireEvent.input(line, { target: { value: '50000' } });
  expect(controller.seekBook).not.toHaveBeenCalled();
  await fireEvent.change(line, { target: { value: '50000' } });
  expect(controller.seekBook).toHaveBeenCalledExactlyOnceWith(150_000);
  play({ playing: false });
  expect(await screen.findByRole('button', { name: 'Play' })).toBeTruthy();
});

it('sets the sleep timer, and shows which one runs', async () => {
  play();
  render(TrayPlayer, { shell });
  await fireEvent.click(await screen.findByRole('button', { name: 'Sleep timer' }));
  await fireEvent.click(screen.getByRole('button', { name: '30 min' }));
  expect(controller.setSleepTimer).toHaveBeenCalledExactlyOnceWith({ kind: 'minutes', minutes: 30 });
  play({ sleep: { kind: 'minutes', minutes: 30 }, sleepRemainingMs: 1_800_000 });
  await fireEvent.click(await screen.findByRole('button', { name: 'Sleep timer, 30:00' }));
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: '30 min', pressed: true })));
  await fireEvent.keyDown(window, { key: 'Escape' });
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Sleep timer, 30:00' })));
});

it('while Bard asks which place is right, nothing here moves the book', async () => {
  play({ awaitingDecision: true });
  render(TrayPlayer, { shell });
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Pause' })).disabled).toBe(true);
  doForTray({ controller } as never, { do: 'seek', bookId: 'b', bookMs: 5 });
  doForTray({ controller } as never, { do: 'toggle' });
  expect(controller.seekBook).not.toHaveBeenCalled();
  expect(controller.togglePlay).not.toHaveBeenCalled();
});

it('with no book open it says so, and opens Bard; Escape closes it', async () => {
  render(TrayPlayer, { shell });
  expect(await screen.findByText('No book is open.')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Open Bard' }));
  expect(shell.showBard).toHaveBeenCalledOnce();
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(shell.actOnWindow).toHaveBeenCalledExactlyOnceWith('close');
});

it('Bard says nothing while nobody looks', () => {
  const heard = vi.fn();
  const other = new FakeLine('bard-tray');
  other.onmessage = heard;
  play();
  play({ bookMs: 131_000 });
  expect(heard).not.toHaveBeenCalled();
  other.postMessage({ here: true });
  expect(heard).toHaveBeenCalledExactlyOnceWith({ data: get(trayNow) });
  play({ bookMs: 132_000 });
  expect(heard).toHaveBeenCalledTimes(2);
});

it('a drag goes where it was meant, also when the next chapter begins meanwhile; never into another book', async () => {
  play({ bookMs: 90_000, chapterIndex: 0 });
  render(TrayPlayer, { shell });
  const line = await screen.findByRole<HTMLInputElement>('slider');
  await fireEvent.input(line, { target: { value: '20000' } });
  play({ bookMs: 101_000, chapterIndex: 1 });
  await tick();
  await fireEvent.change(line);
  expect(controller.seekBook).toHaveBeenCalledExactlyOnceWith(20_000);
  doForTray({ controller } as never, { do: 'seek', bookId: 'other', bookMs: 5 });
  expect(controller.seekBook).toHaveBeenCalledOnce();
});

it('a thumb put back where it was, or held when a question comes, lets the line go on', async () => {
  play({ bookMs: 10_000, chapterIndex: 0 });
  render(TrayPlayer, { shell });
  const line = await screen.findByRole<HTMLInputElement>('slider');
  await fireEvent.input(line, { target: { value: '10000' } });
  await fireEvent.pointerUp(line);
  play({ bookMs: 50_000, chapterIndex: 0 });
  await vi.waitFor(() => expect(line.value).toBe('50000'));
  await fireEvent.input(line, { target: { value: '20000' } });
  play({ bookMs: 51_000, chapterIndex: 0, awaitingDecision: true });
  await vi.waitFor(() => expect(line.value).toBe('51000'));
  expect(controller.seekBook).not.toHaveBeenCalled();
});
