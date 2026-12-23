/** The buttons of the Android check screen; the checks themselves are in `androidCheck.ts`. */
import { Bard, registerPlugin } from '../src/platform/capacitor/bridge';
import { checkA, checkB, signIn, type CheckAudio, type Say } from './androidCheck';

const audio = registerPlugin<CheckAudio>('BardCheck');
const lines = document.getElementById('lines')!;
const buttons = [...document.querySelectorAll('button')];

const say: Say = (text) => {
  const line = document.createElement('p');
  line.textContent = text;
  lines.append(line);
  line.scrollIntoView();
};

function on(id: string, run: () => Promise<unknown>): void {
  document.getElementById(id)!.addEventListener('click', async () => {
    for (const button of buttons) button.disabled = true;
    lines.replaceChildren();
    await run();
    for (const button of buttons) button.disabled = false;
  });
}

on('sign-in', () => signIn(Bard, say));
on('a', () => checkA(Bard, (input, init) => fetch(input, init), say));
on('b', () => checkB(audio, say));
