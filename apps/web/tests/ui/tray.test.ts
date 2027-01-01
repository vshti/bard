// @vitest-environment jsdom
/** Plan 2.3: the small player at the tray: what it hears of the open book, and what it can ask for. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { straight } from '../fakes/services';
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { tick } from 'svelte';
import { get, writable } from 'svelte/store';
import { doForTray, trayNow as nowOf } from '../../src/ui/tray';
import { serveTray } from '../../src/platform/tauri/tray/line';
import TrayPlayer from '../../src/platform/tauri/tray/TrayPlayer.svelte';
import { controllerState, coverUrls, DEFAULT_SETTINGS, indexEntries, library, settings } from '../../src/ui/stores/app';
import { trayText } from '../../src/ui/stores/playerPrefs';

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

const controller = { togglePlay: vi.fn(async () => {}), skip: vi.fn(async () => {}), seekBook: vi.fn(async () => {}), setSleepTimer: vi.fn(), exactly: () => ({ partIndex: 0, offsetMs: (get(controllerState)?.bookMs ?? 0) }) };
const shell = { actOnWindow: vi.fn(async () => {}), showBard: vi.fn(async () => {}), pinned: vi.fn(async () => false), setPinned: vi.fn(async (_: boolean) => {}), sizePlayer: vi.fn(async (_: boolean) => {}), playerSize: vi.fn(async () => 100), setPlayerSize: vi.fn(async (_: number) => {}) };
const sayAgain = { saying: writable<number | null>(null), say: vi.fn(async (_: unknown) => {}), stop: vi.fn() };
const play = (over: object = {}) =>
  controllerState.set({ bookId: 'b', bookMs: 130_000, totalMs: 300_000, chapterIndex: 1, playing: true, speed: 1, sleep: null, sleepRemainingMs: null, awaitingDecision: false, ...over } as never);
let stop: () => void;
let trayNow: ReturnType<typeof nowOf>;
/** Sentence n is second n of the only file. */
const sentence = (i: number) => (i < 0 || i > 99 ? undefined : { index: i, place: { chapter: 0, unit: 0 }, units: 1, file: 0, beginMs: i * 1_000, endMs: (i + 1) * 1_000 });
const narration = { sentence, at: (_: number, ms: number) => sentence(Math.floor(ms / 1_000)) };
const reading = { heard: vi.fn((_: string): unknown => undefined), wordsOf: vi.fn(async (_: string, all: Array<{ index: number }>) => all.map((s) => `Line ${s.index}.`)) };

beforeEach(() => {
  vi.clearAllMocks();
  reading.heard.mockReturnValue(undefined);
  vi.stubGlobal('BroadcastChannel', FakeLine);
  library.set({ books: { b: { id: 'b', title: 'Emma', seriesIds: [], files: [], pdfs: [] } }, series: {} } as never);
  indexEntries.set({ b: { chapters: [{ title: 'One', startMs: 0 }, { title: 'Two', startMs: 100_000 }] } } as never);
  settings.set({ ...DEFAULT_SETTINGS, skipBackMs: 10_000, skipForwardMs: 30_000 });
  controllerState.set(null);
  trayText.set('three');
  trayNow = nowOf({ controller, reading, sayAgain } as never);
  stop = serveTray(trayNow, (ask) => doForTray({ controller, jumps: straight, reading, sayAgain } as never, ask));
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
  doForTray({ controller, jumps: straight } as never, { do: 'seek', bookId: 'b', bookMs: 5 });
  doForTray({ controller, jumps: straight } as never, { do: 'toggle' });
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
  doForTray({ controller, jumps: straight } as never, { do: 'seek', bookId: 'other', bookMs: 5 });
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

it('shows the line that is read, between those around it, and fetches a dozen at a time', async () => {
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 5_500 });
  render(TrayPlayer, { shell });
  const line = await screen.findByText('Line 5.', { selector: '.now p' });
  expect(line.closest('.lines')!.textContent).toMatch(/Line 4\. *Line 5\. *Line 6\./);
  play({ bookMs: 6_100 });
  await screen.findByText('Line 6.', { selector: '.now p' });
  expect(reading.wordsOf).toHaveBeenCalledOnce();
  play({ bookMs: 90_000 });
  await screen.findByText('Line 90.', { selector: '.now p' });
  expect(reading.wordsOf).toHaveBeenCalledTimes(2);
});

it('without the words the player is there all the same, and it does not ask on and on', async () => {
  reading.heard.mockReturnValue(narration);
  reading.wordsOf.mockRejectedValueOnce(new Error('offline'));
  play({ bookMs: 5_500 });
  const { container } = render(TrayPlayer, { shell });
  await screen.findByRole('button', { name: 'Pause' });
  play({ bookMs: 6_500 });
  play({ bookMs: 7_500 });
  await tick();
  expect(reading.wordsOf).toHaveBeenCalledOnce();
  expect(container.querySelector('.now p')!.textContent).toBe('');
});

it('the last line stays while the next words come', async () => {
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 5_500 });
  render(TrayPlayer, { shell });
  await screen.findByText('Line 5.', { selector: '.now p' });
  let come = (): void => {};
  reading.wordsOf.mockImplementationOnce(async (_: string, asked: { index: number }[]) => {
    await new Promise<void>((r) => (come = r));
    return asked.map((s) => `Line ${s.index}.`);
  });
  play({ bookMs: 90_000 });
  await tick();
  expect(screen.getByText('Line 5.', { selector: '.now p' })).toBeTruthy();
  come();
  await screen.findByText('Line 90.', { selector: '.now p' });
});

it('looks for no words while nobody looks', async () => {
  reading.heard.mockReturnValue(narration);
  play();
  play({ bookMs: 131_000 });
  await tick();
  expect(reading.wordsOf).not.toHaveBeenCalled();
});

it('shows the current sentence alone, or no text at all and then fetches none', async () => {
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 5_500 });
  const { container } = render(TrayPlayer, { shell });
  await screen.findByText('Line 5.');
  await fireEvent.click(screen.getByRole('button', { name: 'Text and size' }));
  await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Three lines/, pressed: true })));
  await fireEvent.click(screen.getByRole('button', { name: /^Current sentence/ }));
  await screen.findByText('Line 5.');
  await vi.waitFor(() => expect(screen.queryByText('Line 4.')).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Text and size' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Text and size' }));
  await fireEvent.click(screen.getByRole('button', { name: /^Audiobook only/ }));
  await vi.waitFor(() => expect(container.querySelector('.lines')).toBeNull());
  expect(shell.sizePlayer.mock.calls).toEqual([[true], [false]]);
  expect(get(trayText)).toBe('none');
  play({ bookMs: 90_000 });
  await tick();
  expect(reading.wordsOf).toHaveBeenCalledOnce();
});

it('a book of sound alone has a low player, with no text to choose or to hear again', async () => {
  play();
  render(TrayPlayer, { shell });
  await screen.findByText('Emma');
  expect(shell.sizePlayer.mock.calls).toEqual([[false]]);
  expect(screen.queryByRole('button', { name: 'Text and size' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'What did they just say?' })).toBeNull();
});

it('pinned, it can be dragged by the line at its side, and closed', async () => {
  play();
  const { container } = render(TrayPlayer, { shell });
  await screen.findByText('Emma');
  expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: 'Pin', pressed: false }));
  expect(shell.setPinned).toHaveBeenCalledExactlyOnceWith(true);
  await screen.findByRole('button', { name: 'Pin', pressed: true });
  await fireEvent.pointerDown(container.querySelector('.grip')!, { button: 0 });
  expect(shell.actOnWindow).toHaveBeenLastCalledWith('drag');
  await fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  expect(shell.actOnWindow).toHaveBeenLastCalledWith('close');
});

it('it opens pinned when it was left so', async () => {
  shell.pinned.mockResolvedValueOnce(true);
  render(TrayPlayer, { shell });
  expect(await screen.findByRole('button', { name: 'Pin', pressed: true })).toBeTruthy();
});

it('left open, a choice goes with the book it was for', async () => {
  reading.heard.mockReturnValue(narration);
  play();
  render(TrayPlayer, { shell });
  await fireEvent.click(await screen.findByRole('button', { name: 'Text and size' }));
  reading.heard.mockReturnValue(undefined);
  play({ bookMs: 131_000 });
  await screen.findByRole('slider');
  await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer' }));
  controllerState.set(null);
  expect(await screen.findByRole('button', { name: 'Pin' })).toBeTruthy();
});

it('behind lines it is plain, until the cover is chosen there too', async () => {
  coverUrls.set({ b: 'blob:cover' });
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 5_500 });
  const { container } = render(TrayPlayer, { shell });
  await screen.findByText('Line 5.');
  expect(container.querySelectorAll('img')).toHaveLength(1);
  expect(container.querySelector('.behind')).toBeNull();
  await fireEvent.click(screen.getByRole('button', { name: 'Text and size' }));
  await fireEvent.click(screen.getByRole('button', { name: 'Cover', pressed: false }));
  await vi.waitFor(() => expect(container.querySelector('.behind')).toBeTruthy());
  await fireEvent.click(screen.getByRole('button', { name: 'Plain', pressed: false }));
  await vi.waitFor(() => expect(container.querySelector('.behind')).toBeNull());
  trayText.set('none');
  await vi.waitFor(() => expect(container.querySelector('.behind')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Plain' })).toBeNull();
  coverUrls.set({});
});

it('shows the cover whole beside the title, and dimmed behind; a choice leaves the controls', async () => {
  coverUrls.set({ b: 'blob:cover' });
  play();
  const { container } = render(TrayPlayer, { shell });
  await screen.findByText('Emma');
  expect([...container.querySelectorAll('img')].map((i) => [i.className.includes('behind'), i.getAttribute('src')])).toEqual([[true, 'blob:cover'], [false, 'blob:cover']]);
  await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer', expanded: false }));
  expect(shell.sizePlayer).toHaveBeenLastCalledWith(true);
  expect(screen.queryByText('Emma')).toBeNull();
  expect(screen.getByRole('button', { name: 'Pause' })).toBeTruthy();
  expect(screen.getByRole('slider')).toBeTruthy();
  await fireEvent.click(screen.getByRole('button', { name: 'Sleep timer', expanded: true }));
  expect(await screen.findByText('Emma')).toBeTruthy();
  coverUrls.set({});
});

it('text that is turned on does not make it low first', async () => {
  trayText.set('none');
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 5_500 });
  render(TrayPlayer, { shell });
  await fireEvent.click(await screen.findByRole('button', { name: 'Text and size' }));
  await fireEvent.click(screen.getByRole('button', { name: /^Three lines/ }));
  await screen.findByText('Line 5.');
  expect(shell.sizePlayer.mock.calls).toEqual([[false], [true]]);
});

it('says again what was just said, also when it shows no text, and is still when that closes', async () => {
  trayText.set('none');
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 20_500 });
  const { container } = render(TrayPlayer, { shell });
  const button = await screen.findByRole('button', { name: 'What did they just say?' });
  expect(reading.wordsOf).not.toHaveBeenCalled();
  await fireEvent.click(button);
  expect((await screen.findByRole('button', { name: 'Line 20.' })).getAttribute('aria-current')).toBe('true');
  expect([...container.querySelectorAll('.sentences button')].map((b) => b.textContent)).toEqual([14, 15, 16, 17, 18, 19, 20].map((n) => `Line ${n}.`));
  // It goes along, and what is there stays.
  play({ bookMs: 21_500 });
  await screen.findByRole('button', { name: 'Line 21.' });
  expect(screen.getByRole('button', { name: 'Line 14.' })).toBeTruthy();
  sayAgain.say.mockRejectedValueOnce(new Error('offline'));
  await fireEvent.click(screen.getByRole('button', { name: 'Line 18.' }));
  expect(sayAgain.say).toHaveBeenCalledExactlyOnceWith(sentence(18));
  await screen.findByText("This sentence can't be played right now");
  await fireEvent.click(screen.getByRole('button', { name: 'Line 19.' }));
  sayAgain.saying.set(19);
  await vi.waitFor(() => expect(container.querySelector('.saying')?.textContent).toBe('Line 19.'));
  expect(screen.queryByText("This sentence can't be played right now")).toBeNull();
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(sayAgain.stop).toHaveBeenCalledOnce();
  expect(await screen.findByText('Emma')).toBeTruthy();
  expect(container.querySelector('.lines')).toBeNull();
  sayAgain.saying.set(null);
});

it('its size is chosen with a slider, for a book of sound alone too, and it grows once that is let go', async () => {
  shell.playerSize.mockResolvedValueOnce(130);
  play();
  render(TrayPlayer, { shell });
  await fireEvent.click(await screen.findByRole('button', { name: 'Size of this player' }));
  const slider = screen.getByRole<HTMLInputElement>('slider', { name: 'Size of this player' });
  expect(slider.value).toBe('130');
  expect(document.activeElement).toBe(slider);
  await fireEvent.input(slider, { target: { value: '180' } });
  expect(screen.getByText('180%')).toBeTruthy();
  expect(shell.setPlayerSize).not.toHaveBeenCalled();
  await fireEvent.change(slider);
  expect(shell.setPlayerSize).toHaveBeenCalledExactlyOnceWith(180);
  // The low player has room for it.
  expect(shell.sizePlayer.mock.calls).toEqual([[false]]);
});

it('with a book that has text, the size stands above the choice of text', async () => {
  reading.heard.mockReturnValue(narration);
  play({ bookMs: 5_500 });
  render(TrayPlayer, { shell });
  await fireEvent.click(await screen.findByRole('button', { name: 'Text and size' }));
  expect(screen.getByRole('slider', { name: 'Size of this player' })).toBeTruthy();
  expect(screen.getByRole('button', { name: /^Three lines/ })).toBe(document.activeElement);
});
