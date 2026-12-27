/** Which checks `emulator-check.mjs` runs, in which order, and on how many emulators. */

const GB = 1024 ** 3;
/** What one takes of this PC at most, after an hour of checks: measured with the emulator `bard37`. */
const MEMORY = 6.4 * GB;
/** With so much for each, a full run on two has passed, though little of this PC's memory was left at its end. */
const LEAST = 5.5 * GB;
/** Stays free for everything else. */
const SPARE = GB;
/** Each has two cores of its own, and its Android decodes, draws and starts apps in bursts. */
const CORES = 4;

/** What the command line asks for. `leftOut` are the checks that `--quick` leaves out: those with a long wait. */
export function optionsOf(args, checks) {
  const refuse = (why) => { throw new Error(`emulator-check.mjs: ${why}`); };
  const names = [];
  let [emulators, installs, films, isQuick] = [1, false, false, false];
  const rest = [...args];
  while (rest.length) {
    const arg = rest.shift();
    if (arg === '--install') installs = true;
    else if (arg === '--film') films = true;
    else if (arg === '--quick') isQuick = true;
    else if (arg === '--emulators' || arg.startsWith('--emulators=')) {
      const number = arg.includes('=') ? arg.split('=')[1] : rest.shift();
      if (!/^[1-9]\d*$/.test(number ?? '')) refuse('--emulators needs a number, 1 or more');
      emulators = Number(number);
    } else if (Object.hasOwn(checks, arg)) names.push(arg);
    else refuse(`no check or option called ${arg}; --list shows the checks`);
  }
  const wanted = names.length ? names : Object.keys(checks);
  const leftOut = isQuick ? wanted.filter((name) => checks[name].waits) : [];
  const left = wanted.filter((name) => !leftOut.includes(name));
  if (!left.length) refuse('nothing is left to check');
  return { names: left, leftOut, emulators, installs, films };
}

/** With several emulators the longest waits come first, so that none of them is left for the end. */
export function inOrder(names, checks, emulators) {
  const waits = (name) => (emulators > 1 && checks[name].waits) || 0;
  const isLast = (name) => (checks[name].removes ? 1 : 0); // it takes a book out of its fake Drive
  return names.toSorted((a, b) => isLast(a) - isLast(b) || waits(b) - waits(a));
}

/**
 * How many of the emulators asked for this PC carries, and what to say about its memory. `starts` of them don't run
 * yet. With too little free memory it is as many as fit, and one at least. More than the cores carry is refused.
 */
export function carried({ emulators, starts, cores, freeBytes }) {
  if (emulators === 1) return { emulators, warning: null };
  const most = Math.max(1, Math.floor(cores / CORES));
  if (emulators > most) throw new Error(`${emulators} emulators are too many: this PC carries at most ${most} with its ${cores} cores`);
  const gb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;
  const plenty = starts * MEMORY + SPARE;
  if (freeBytes >= plenty) return { emulators, warning: null };
  const fit = Math.max(1, emulators - starts + Math.max(0, Math.floor((freeBytes - SPARE) / LEAST)));
  if (fit < emulators) return { emulators: fit, warning: `Too little free memory for ${emulators} emulators (${gb(freeBytes)}): the checks run on ${fit}` };
  return { emulators, warning: `Memory is tight: ${gb(freeBytes)} are free, and ${emulators} emulators can take up to ${gb(plenty)}. Best start nothing big until this ends` };
}

/** The checks that several emulators share: each takes the next one when it is free. */
export class Shared {
  #waiting;
  #inHand = new Map();
  constructor(names) {
    this.#waiting = [...names];
  }
  next(emulator) {
    const name = this.#waiting.shift() ?? null;
    if (name) this.#inHand.set(emulator, name);
    return name;
  }
  done(emulator) {
    this.#inHand.delete(emulator);
  }
  /** What it had begun and never told the result of. */
  ended(emulator) {
    const name = this.#inHand.get(emulator);
    this.done(emulator);
    return name ? [name] : [];
  }
  /** What nobody has begun. Nobody can take it after this. */
  left() {
    return this.#waiting.splice(0);
  }
}
