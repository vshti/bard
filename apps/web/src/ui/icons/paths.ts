/**
 * Plan 1.3 Task 1: the Bard icon set, drawn in the lyre's style — a 24 px
 * grid, round caps and joins, gentle curves, no fills except the play
 * triangle. Each entry is one or more SVG path `d` strings for
 * `<Icon viewBox="0 0 24 24" stroke-width="1.75">`.
 */

export type IconName =
  | 'home'
  | 'open'
  | 'library'
  | 'series'
  | 'statistics'
  | 'downloads'
  | 'finished'
  | 'settings'
  | 'play'
  | 'pause'
  | 'prev'
  | 'next'
  | 'back'
  | 'forward'
  | 'sliders'
  | 'chevron-down'
  | 'letters'
  | 'pin'
  | 'list'
  | 'more'
  | 'moon'
  | 'clock'
  | 'status'
  | 'check-off'
  | 'sun'
  | 'gauge'
  | 'bookmark-plus'
  | 'bookmark'
  | 'scissors'
  | 'volume'
  | 'screen'
  | 'check'
  | 'chevron-left'
  | 'chevron-right'
  | 'close'
  | 'refresh'
  | 'sync'
  | 'sync-off'
  | 'undo'
  | 'download'
  | 'cloud'
  | 'trash'
  | 'split'
  | 'merge'
  | 'info'
  | 'folder'
  | 'edit'
  | 'book'
  | 'headphones'
  | 'search'
  | 'paste'
  | 'picture'
  | 'plus'
  | 'said'
  | 'map'
  | 'sentence-back'
  | 'sentence-next'
  | 'panel-left'
  | 'eye'
  | 'eye-off'
  | 'up-next'
  | 'up-next-off'
  | 'grow'
  | 'grip';

/** Every name in the union, for tests and iteration. */
export const ICON_NAMES = [
  'up-next',
  'up-next-off',
  'grip',
  'eye',
  'eye-off',
  'panel-left',
  'letters',
  'pin',
  'home',
  'library',
  'series',
  'statistics',
  'downloads',
  'finished',
  'settings',
  'play',
  'pause',
  'prev',
  'next',
  'back',
  'forward',
  'chevron-down',
  'list',
  'more',
  'moon',
  'clock',
  'status',
  'check-off',
  'sun',
  'gauge',
  'bookmark-plus',
  'bookmark',
  'scissors',
  'volume',
  'screen',
  'check',
  'chevron-left',
  'chevron-right',
  'close',
  'refresh',
  'sync',
  'sync-off',
  'undo',
  'download',
  'cloud',
  'trash',
  'split',
  'merge',
  'info',
  'folder',
  'edit',
  'book',
  'headphones',
  'search',
  'paste',
  'picture',
  'sentence-back',
  'sentence-next',
] as const satisfies readonly IconName[];

/**
 * Path data per icon. Motifs: a pennant-topped inn (home), a bookshelf with
 * four spines (library), three offset tomes (series), a satchel with a down
 * arrow on the flap (downloads), a laurel wreath (finished), and a lute neck
 * with three tuning pegs (settings). Player icons are standard shapes in the
 * same stroke.
 */
export const ICON_PATHS: Record<IconName, string[]> = {
  // A small inn: gabled roof, body, door, and a pennant on the ridge.
  // A list, with a plus or a minus at its end.
  'up-next': ['M4 6h16', 'M4 12h16', 'M4 18h7', 'M18 15v6', 'M15 18h6'],
  'up-next-off': ['M4 6h16', 'M4 12h16', 'M4 18h7', 'M15 18h6'],
  grow: ['M4.5 9 V4.5 H9', 'M4.5 4.5 L10 10', 'M19.5 15 V19.5 H15', 'M19.5 19.5 L14 14'],
  grip: ['M5 9h14', 'M5 15h14'],
  home: [
    'M4 11 L12 4 L20 11',
    'M6 10 V20 H18 V10',
    'M10 20 V15 H14 V20',
    'M12 4 V2',
    'M12 2 L16 3.2 L12 4.6',
  ],
  // A bookshelf: frame, shelf line, and four spines of different heights.
  library: [
    'M5 4 H19 V20 H5 Z',
    'M5 12 H19',
    'M8 6 V10',
    'M11 7 V10',
    'M14 5.5 V10',
    'M17 6.5 V10',
    'M8 14.5 V18',
    'M12 15 V18',
    'M16 14 V18',
  ],
  // Three stacked tomes, slightly offset, spines on the left.
  series: [
    'M7 5 H19 V9 H7 Z',
    'M5 9.5 H17 V13.5 H5 Z',
    'M8 14 H20 V18 H8 Z',
    'M9 6.2 V7.8',
    'M7.5 10.7 V12.3',
    'M10.5 15.2 V16.8',
  ],
  // Three bars on a line.
  statistics: ['M4 20 H20', 'M7 20 V13', 'M12 20 V5', 'M17 20 V9'],
  // A satchel: rounded body, strap, flap, and a down arrow on the flap.
  downloads: [
    'M5 9 C5 7.9 5.9 7 7 7 H17 C18.1 7 19 7.9 19 9 V18 C19 19.1 18.1 20 17 20 H7 C5.9 20 5 19.1 5 18 Z',
    'M9 7 C9 5.3 10.3 4 12 4 C13.7 4 15 5.3 15 7',
    'M5 12 H19',
    'M12 13.5 V17.5',
    'M10 15.8 L12 17.8 L14 15.8',
  ],
  // A laurel wreath: two curved branches meeting at the base, leaf notches.
  finished: [
    'M12 20 C7 18 4.5 13.5 5.5 8',
    'M12 20 C17 18 19.5 13.5 18.5 8',
    'M6.2 10.5 C7.4 10.2 8.4 10.6 9 11.6',
    'M5.6 13.2 C6.8 12.9 7.8 13.3 8.4 14.3',
    'M6 16 C7.2 15.7 8.2 16.1 8.8 17.1',
    'M17.8 10.5 C16.6 10.2 15.6 10.6 15 11.6',
    'M18.4 13.2 C17.2 12.9 16.2 13.3 15.6 14.3',
    'M18 16 C16.8 15.7 15.8 16.1 15.2 17.1',
  ],
  // A lute neck with three tuning pegs: short neck, head, pegs, soundbox.
  settings: [
    'M12 3 V9',
    'M10 4 H14',
    'M10 6.5 H14',
    'M10 9 H14',
    'M8.5 9 C7.5 11 7.5 14 9 16 C10.5 18 13.5 18 15 16 C16.5 14 16.5 11 15.5 9',
    'M10.5 12.5 H13.5',
  ],
  // Player icons: standard shapes, same stroke. The play triangle is filled.
  play: ['M8 5.5 L18 12 L8 18.5 Z'],
  pause: ['M9 5 V19', 'M15 5 V19'],
  prev: ['M17 6 L9 12 L17 18 Z', 'M7 6 V18'],
  next: ['M7 6 L15 12 L7 18 Z', 'M17 6 V18'],
  // Three quarters of a circle with an arrowhead at the top; Icon draws the
  // seconds inside the ring (its centre is 12, 12.5).
  back: ['M12 4.5 A8 8 0 1 1 4 12.5', 'M14.6 1.9 L12 4.5 L14.6 7.1'],
  forward: ['M12 4.5 A8 8 0 1 0 20 12.5', 'M9.4 1.9 L12 4.5 L9.4 7.1'],
  // Two sliders: sort and filter.
  sliders: ['M4 8 H13', 'M18 8 H20', 'M15.5 5.5 A2.5 2.5 0 1 0 15.5 10.5 A2.5 2.5 0 1 0 15.5 5.5', 'M4 16 H6', 'M11 16 H20', 'M8.5 13.5 A2.5 2.5 0 1 0 8.5 18.5 A2.5 2.5 0 1 0 8.5 13.5'],
  'chevron-down': ['M6 9.5 L12 15 L18 9.5'],
  list: ['M8 6.5 H19', 'M8 12 H19', 'M8 17.5 H19', 'M4.5 6.5 H5', 'M4.5 12 H5', 'M4.5 17.5 H5'],
  // Three dots, stacked.
  more: [
    'M11.4 6 a0.6 0.6 0 1 0 1.2 0 a0.6 0.6 0 1 0 -1.2 0',
    'M11.4 12 a0.6 0.6 0 1 0 1.2 0 a0.6 0.6 0 1 0 -1.2 0',
    'M11.4 18 a0.6 0.6 0 1 0 1.2 0 a0.6 0.6 0 1 0 -1.2 0',
  ],
  moon: ['M19 14.5 C17.8 17.8 14.6 20 11 19.5 C7 19 4 15.5 4.5 11.5 C5 8 7.5 5.2 11 4.5 C10 7.5 11 11 13.5 13 C15.5 14.5 17.5 14.8 19 14.5 Z'],
  // A clock with the hands at four: the sleep timer. The moon is for a dark page.
  clock: ['M12 4 A8 8 0 1 1 12 20 A8 8 0 1 1 12 4 Z', 'M12 7.8 V12 L15 14'],
  // A closed book with a tick on it: where a book stands with its reader.
  status: ['M7.5 4 H18 V20 H7.5 C6.1 20 5 18.9 5 17.5 V6.5 C5 5.1 6.1 4 7.5 4 Z', 'M5 17.5 C5 16.1 6.1 15.5 7.5 15.5 H18', 'M8.8 9.8 L11 12 L15 7.6'],
  'check-off': ['M5 12.5 L10 17.5 L19 7', 'M5 5 L19 19'],
  sun: ['M12 8 A4 4 0 1 1 12 16 A4 4 0 1 1 12 8 Z', 'M12 3 V5', 'M12 19 V21', 'M3 12 H5', 'M19 12 H21', 'M5.6 5.6 L7.1 7.1', 'M16.9 16.9 L18.4 18.4', 'M18.4 5.6 L16.9 7.1', 'M7.1 16.9 L5.6 18.4'],
  gauge: [
    'M4.5 16.5 A8.5 8.5 0 1 1 19.5 16.5',
    'M12 13 L15.5 9',
    'M12 12.2 V13.8',
  ],
  // A bookmark with a small plus beside it.
  'bookmark-plus': [
    'M7 4 H15 C15.6 4 16 4.4 16 5 V20 L11 16.5 L6 20 V5 C6 4.4 6.4 4 7 4 Z',
    'M18.5 8 V13',
    'M16 10.5 H21',
  ],
  // A plain bookmark (used by later tasks).
  bookmark: ['M7 4 H17 C17.6 4 18 4.4 18 5 V20 L12 16 L6 20 V5 C6 4.4 6.4 4 7 4 Z'],
  // Scissors: two blades crossing, two finger loops.
  scissors: [
    'M8.5 8.5 L18 18',
    'M15.5 8.5 L6 18',
    'M6.8 5.2 A2.3 2.3 0 1 1 6.7 9.8 A2.3 2.3 0 0 1 6.8 5.2 Z',
    'M17.2 5.2 A2.3 2.3 0 1 0 17.3 9.8 A2.3 2.3 0 0 0 17.2 5.2 Z',
  ],
  // Volume: speaker cone and two sound arcs.
  volume: [
    'M4 9.5 H7 L11.5 5.5 V18.5 L7 14.5 H4 Z',
    'M14.5 9 C15.8 10.2 15.8 13.8 14.5 15',
    'M17 6.5 C19.5 9 19.5 15 17 17.5',
  ],
  // A screen on its stand, with a small gleam on the glass.
  screen: [
    'M6 4.5 H18 C19.1 4.5 20 5.4 20 6.5 V14 C20 15.1 19.1 16 18 16 H6 C4.9 16 4 15.1 4 14 V6.5 C4 5.4 4.9 4.5 6 4.5 Z',
    'M12 16 V19.5',
    'M8.5 19.5 H15.5',
    'M7.5 10 C7.5 8.8 8.3 8 9.5 8',
  ],
  // A simple check mark (used by later tasks' switches).
  check: ['M5 12.5 L10 17.5 L19 7'],
  // Buttons and badges that used to be symbol characters (owner rule, 2026-12-22).
  'chevron-left': ['M14.5 6 L9 12 L14.5 18'],
  'chevron-right': ['M9.5 6 L15 12 L9.5 18'],
  // "Aa", and a drawing pin.
  letters: ['M3.5 18 L8.5 6 L13.5 18', 'M5.3 14 H11.7', 'M20.5 12 V18', 'M20.5 15 A2.8 2.8 0 1 1 14.9 15 A2.8 2.8 0 1 1 20.5 15 Z'],
  pin: ['M9 4 H15 L14.3 10 L17.5 13.5 H6.5 L9.7 10 Z', 'M12 13.5 V20'],
  close: ['M6.5 6.5 L17.5 17.5', 'M17.5 6.5 L6.5 17.5'],
  // Two arrows after each other in a round; and the same, struck through.
  sync: ['M5 11 A7.2 7.2 0 0 1 18 7.5', 'M18.6 3.6 V8 H14.2', 'M19 13 A7.2 7.2 0 0 1 6 16.5', 'M5.4 20.4 V16 H9.8'],
  'sync-off': ['M5 11 A7.2 7.2 0 0 1 8.6 5.7', 'M12 4.8 A7.2 7.2 0 0 1 18 7.5', 'M18.6 3.6 V8 H14.2', 'M19 13 A7.2 7.2 0 0 1 17.8 16.3', 'M14.5 18.8 A7.2 7.2 0 0 1 6 16.5', 'M5.4 20.4 V16 H9.8', 'M4 4 L20 20'],
  refresh: ['M19 12 A7 7 0 1 1 16.5 6.6', 'M17.2 3 V7.2 H13'],
  undo: ['M5.5 9.5 H14 C17 9.5 19 11.5 19 14.2 C19 17 17 19 14 19 H9', 'M9.5 5.5 L5.5 9.5 L9.5 13.5'],
  download: ['M12 4.5 V15', 'M7.5 10.8 L12 15.3 L16.5 10.8', 'M5.5 19.5 H18.5'],
  cloud: ['M7.5 18 C5 18 3.5 16.3 3.5 14.2 C3.5 12.2 5 10.7 6.9 10.5 C7.4 7.9 9.5 6 12.2 6 C15 6 17.2 8 17.5 10.7 C19.3 10.9 20.5 12.4 20.5 14.2 C20.5 16.3 19 18 16.8 18 Z'],
  trash: ['M5 7 H19', 'M9.5 7 V4.5 H14.5 V7', 'M7 7 L7.8 19.5 H16.2 L17 7', 'M10.5 10.5 V16', 'M13.5 10.5 V16'],
  // One stem into two; two into one.
  split: ['M12 20 V13 L6 7', 'M12 13 L18 7', 'M6 11 V7 H10', 'M14 7 H18 V11'],
  merge: ['M6 20 L12 13.5 L18 20', 'M12 13.5 V4.5', 'M8 8.5 L12 4.5 L16 8.5'],
  info: ['M12 4 A8 8 0 1 1 12 20 A8 8 0 1 1 12 4 Z', 'M12 11.2 V16', 'M12 8 V8.2'],
  folder: ['M4 7 C4 6.4 4.4 6 5 6 H9.5 L11.5 8.5 H19 C19.6 8.5 20 8.9 20 9.5 V18 C20 18.6 19.6 19 19 19 H5 C4.4 19 4 18.6 4 18 Z'],
  // An eye, open and struck out.
  eye: ['M3.5 12 C6 7.8 9 6 12 6 C15 6 18 7.8 20.5 12 C18 16.2 15 18 12 18 C9 18 6 16.2 3.5 12 Z', 'M12 9.5 A2.5 2.5 0 1 1 12 14.5 A2.5 2.5 0 1 1 12 9.5 Z'],
  'eye-off': ['M3.5 12 C6 7.8 9 6 12 6 C15 6 18 7.8 20.5 12 C18 16.2 15 18 12 18 C9 18 6 16.2 3.5 12 Z', 'M12 9.5 A2.5 2.5 0 1 1 12 14.5 A2.5 2.5 0 1 1 12 9.5 Z', 'M5 19 L19 5'],
  // A pencil.
  edit: ['M5 19 L6 15 L15.6 5.4 C16.4 4.6 17.7 4.6 18.5 5.4 C19.4 6.3 19.4 7.6 18.5 8.4 L9 18 Z', 'M13.6 7.4 L16.6 10.4'],
  // An open book: two pages and the fold.
  book: ['M12 6.5 C10 5 7 4.6 4 5 V18 C7 17.6 10 18 12 19.5 C14 18 17 17.6 20 18 V5 C17 4.6 14 5 12 6.5 Z', 'M12 6.5 V19.5'],
  // Headphones: the band and two cups.
  headphones: [
    'M4.5 14 V12 A7.5 7.5 0 0 1 19.5 12 V14',
    'M4.5 14 H7 V19.5 H6 C5.2 19.5 4.5 18.8 4.5 18 Z',
    'M19.5 14 H17 V19.5 H18 C18.8 19.5 19.5 18.8 19.5 18 Z',
  ],
  // A magnifier, a clipboard, and a framed picture with hills and a sun.
  search: ['M10.5 4.5 A6 6 0 1 1 10.5 16.5 A6 6 0 1 1 10.5 4.5 Z', 'M15 15 L19.5 19.5'],
  paste: ['M8 5.5 H6 V20 H18 V5.5 H16', 'M9 4 H15 V7.5 H9 Z'],
  picture: ['M4 6 H20 V18 H4 Z', 'M4 15.5 L9 11 L13 14.8 L15.5 12.5 L20 16.5', 'M15.5 9.2 H15.6'],
  // Lines of text, and the way through them.
  'panel-left': ['M5 5 H19 C19.6 5 20 5.4 20 6 V18 C20 18.6 19.6 19 19 19 H5 C4.4 19 4 18.6 4 18 V6 C4 5.4 4.4 5 5 5 Z', 'M9.5 5 V19'],
  /** Bard's own window, from the small player. */
  open: ['M13.5 5 H19 V10.5', 'M19 5 L11.5 12.5', 'M10 6.5 H6 C5.4 6.5 5 6.9 5 7.5 V18 C5 18.6 5.4 19 6 19 H16.5 C17.1 19 17.5 18.6 17.5 18 V14'],
  plus: ['M12 5 V19', 'M5 12 H19'],
  said: ['M4.5 5.5 H19.5 V15.5 H11.5 L7.5 19 V15.5 H4.5 Z', 'M8 9 H16', 'M8 12 H13'],
  map: ['M4 6.5 L9.5 4.5 L14.5 7 L20 5 V17.5 L14.5 19.5 L9.5 17 L4 19 Z', 'M9.5 4.5 V17', 'M14.5 7 V19.5'],
  'sentence-back': ['M4 6 H20', 'M4 11 H15', 'M20 17 H5', 'M8.5 13.5 L5 17 L8.5 20.5'],
  'sentence-next': ['M4 6 H20', 'M9 11 H20', 'M4 17 H19', 'M15.5 13.5 L19 17 L15.5 20.5'],
};

/** Icons drawn as a filled shape rather than a stroke outline. */
export const ICON_FILLED: ReadonlySet<IconName> = new Set<IconName>(['play']);