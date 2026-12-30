/** Plan 1.6 Task 4: what the fields of the edit sheet mean. Pure. */
import type { Details } from '../app/hardcover';
import type { BookForEdit, DetailField } from '../app/services';
import type { EditChange, SeriesRef } from '../core/library/edits';

/** The fields as they are on screen. */
export interface EditForm {
  title: string;
  author: string;
  /** A series' id, `NO_SERIES` or `NEW_SERIES`. */
  series: string;
  newSeries: string;
  number: string;
  description: string;
  narrator: string;
  /** With commas between them, as `moods`. */
  genres: string;
  moods: string;
  year: string;
}

/** Values of the series picker that are no id: Drive's ids have no colon. */
export const NO_SERIES = '';
export const NEW_SERIES = 'new:';

export type FormField = 'title' | 'author' | 'series' | 'number' | DetailField;

export interface ReadForm {
  /** Only what differs from the book as it was loaded; `null` where that is the original. */
  change: EditChange;
  /** Fields that can't be saved like this, with the reason. They are not in `change`. */
  errors: Partial<Record<FormField, string>>;
  /** Fields that show the original. */
  original: Record<FormField, boolean>;
}

const numberText = (n: number | null): string => (n === null ? '' : String(n));

const DETAILS: DetailField[] = ['description', 'narrator', 'genres', 'moods', 'year'];
export type SaidText = Record<DetailField, string>;
/** What Hardcover says, as text to type in. */
export function saidText(d: Details | null | undefined): SaidText {
  return {
    description: d?.description ?? '',
    narrator: d?.narrators?.join(', ') ?? '',
    genres: d?.genres?.join(', ') ?? '',
    moods: d?.moods?.join(', ') ?? '',
    year: d?.year ? String(d.year) : '',
  };
}
const detailText = (book: BookForEdit, which: 'current' | 'original', field: DetailField, said: SaidText): string =>
  book.details[field][which === 'current' ? 'own' : 'file'] ?? said[field];

/** The fields filled with what the book has now, or had originally. `said`: shows where the book itself says nothing. */
export function formOf(book: BookForEdit, which: 'current' | 'original', said: SaidText): EditForm {
  return {
    title: book.title[which],
    author: book.author[which],
    series: book.series[which]?.id ?? NO_SERIES,
    newSeries: '',
    number: numberText(book.seriesIndex[which]),
    ...(Object.fromEntries(DETAILS.map((f) => [f, detailText(book, which, f, said)])) as SaidText),
  };
}

// ------------------------------------------------------------------ chapter names

/** A name per chapter as the sheet keeps it; `null` = the original, whatever that is by then. */
export type KeptNames = Array<string | null>;

/** Text fields have no line breaks. */
const oneLine = (name: string): string => name.replace(/[\r\n]+/g, ' ');

/**
 * What each chapter is called when it isn't renamed, once `title` is saved.
 * The one chapter that is called after the book goes with the title.
 */
export function originalNames(book: BookForEdit, title: string): string[] {
  const originals = (book.chapters ?? []).map((c) => oneLine(c.original));
  const to = titleChange(title, book);
  if (!book.onlyChapter || to === undefined || to?.value === '') return originals;
  return [oneLine(to === null ? book.onlyChapter.unedited : to.value)];
}

/**
 * Names as typed, to keep: trimmed, and blank ones are the original again.
 * One that still reads as in `kept` stays what it was there.
 */
export function keepNames(names: string[], originals: string[], kept: KeptNames): KeptNames {
  return names.map((name, i) => {
    const t = name.trim();
    if (t === (kept[i] ?? originals[i]!).trim()) return kept[i]!;
    return t === '' || t === originals[i]!.trim() ? null : t;
  });
}

/** The steps to undo, as kept: without those that would change nothing, now that the names are trimmed. */
export function keepSteps(steps: KeptNames[], names: KeptNames): KeptNames[] {
  return steps.filter((step, i) => step.some((name, k) => name !== (steps[i + 1] ?? names)[k]));
}

/** Kept names, to show. */
export function showNames(kept: KeptNames, originals: string[]): string[] {
  return kept.map((name, i) => name ?? originals[i]!);
}

/** The names the book was loaded with. */
export function loadedNames(book: BookForEdit): KeptNames {
  if (book.onlyChapter?.named) return [oneLine(book.chapters![0]!.current).trim()];
  return (book.chapters ?? []).map(({ original, current }) => {
    const name = oneLine(current).trim();
    return name === oneLine(original).trim() ? null : name;
  });
}

/** Only the names that changed. Chapters can share a key: one change goes for all of them, a new name before a reset. */
function readNames(kept: KeptNames, book: BookForEdit): EditChange['chapters'] {
  const loaded = loadedNames(book);
  const changes = new Map<string, { value: string } | null>();
  book.chapters?.forEach(({ key }, i) => {
    const name = kept[i] ?? null;
    if (name !== loaded[i] && !changes.get(key)) changes.set(key, name === null ? null : { value: name });
  });
  return changes.size > 0 ? Object.fromEntries(changes) : undefined;
}

// ------------------------------------------------------------------ the fields

/** A number of 0 or more, with a point or a comma; null = blank, undefined = neither. */
function readNumber(text: string, known: Array<number | null>): number | null | undefined {
  const t = text.trim();
  if (t === '') return null;
  // As we wrote it ourselves, whatever that looks like (1e-7).
  const same = known.find((n) => numberText(n) === t);
  if (same !== undefined) return same;
  if (!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(t)) return undefined;
  const n = Number(t.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
}

/** The change that makes `next` of a value, or undefined when it is that already. */
function changeTo<T>(next: T, now: { original: T; current: T }): { value: T } | null | undefined {
  if (next === now.current) return undefined;
  return next === now.original ? null : { value: next };
}

const titleChange = (title: string, book: BookForEdit): { value: string } | null | undefined =>
  changeTo(title.trim(), { original: book.title.original.trim(), current: book.title.current.trim() });

const listIn = (text: string): string[] => [...new Set(text.split(/[,;\n]/).map((t) => t.trim()).filter(Boolean))];
/** As it is compared and stored. */
const tidy = (field: string, text: string): string => (field === 'genres' || field === 'moods' ? listIn(text).join(', ') : text.replace(/\r\n?/g, '\n').trim());

const nameKey = (title: string): string => title.trim().normalize('NFC').toLowerCase();

/**
 * `topLevel`: the top-level series there are now; those the book was loaded
 * with count too. `newId`: the id for a series that isn't there yet.
 */
export function readForm(form: EditForm, names: KeptNames, book: BookForEdit, topLevel: SeriesRef[], newId: string, said: SaidText): ReadForm {
  const change: EditChange = {};
  const errors: ReadForm['errors'] = {};

  const title = titleChange(form.title, book);
  if (title && title.value === '') errors.title = 'Enter a title.';
  else if (title !== undefined) change.title = title;

  const author = changeTo(form.author.trim(), { original: book.author.original.trim(), current: book.author.current.trim() });
  if (author !== undefined) change.author = author;

  let series: SeriesRef | null | undefined = null;
  if (form.series === NEW_SERIES) {
    const name = form.newSeries.trim();
    const known = [...topLevel, ...book.seriesOptions.filter((o) => o.topLevel)];
    series = name
      ? (known.find((s) => nameKey(s.title) === nameKey(name)) ?? { id: newId, title: name })
      : undefined;
  } else if (form.series !== NO_SERIES) {
    series = book.seriesOptions.find((o) => o.id === form.series);
  }
  if (series === undefined) {
    errors.series = 'Enter a series name.';
  } else {
    // By id: a series may have got another title since the edit was made.
    const to = changeTo(series?.id ?? null, {
      original: book.series.original?.id ?? null,
      current: book.series.current?.id ?? null,
    });
    if (to !== undefined) change.series = to && { value: series && { id: series.id, title: series.title } };
  }

  const number = readNumber(form.number, [book.seriesIndex.current, book.seriesIndex.original]);
  if (number === undefined) {
    errors.number = 'Enter a number, or leave it blank.';
  } else {
    const to = changeTo(number, book.seriesIndex);
    if (to !== undefined) change.seriesIndex = to;
  }

  const isOriginal = {} as Record<DetailField, boolean>;
  for (const field of DETAILS) {
    const text = tidy(field, form[field]);
    const original = tidy(field, detailText(book, 'original', field, said));
    isOriginal[field] = text === original;
    const to = changeTo(text, { original, current: tidy(field, detailText(book, 'current', field, said)) });
    if (to === undefined) continue;
    if (field === 'year') {
      if (to && !/^\d{0,4}$/.test(text)) errors.year = 'Enter a year, or leave it blank.';
      else change.year = to && { value: text === '' ? null : Number(text) };
    } else if (field === 'genres' || field === 'moods') change[field] = to && { value: listIn(text) };
    else change[field] = to;
  }

  const chapters = readNames(names, book);
  if (chapters) change.chapters = chapters;

  return {
    change,
    errors,
    original: {
      title: form.title.trim() === book.title.original.trim(),
      author: form.author.trim() === book.author.original.trim(),
      series: form.series === (book.series.original?.id ?? NO_SERIES),
      number: number === book.seriesIndex.original,
      ...isOriginal,
    },
  };
}

// ------------------------------------------------------------------ what Hardcover has

export interface Choice {
  field: Exclude<FormField, 'number'>;
  label: string;
  /** On Hardcover. */
  there: string;
  /** In the sheet; '' for nothing. */
  here: string;
}

const LABELS: Record<Choice['field'], string> = {
  title: 'Title', author: 'Author', narrator: 'Narrator', series: 'Series', year: 'First published', description: 'Description', genres: 'Genres', moods: 'Moods',
};

/** The series of that name, also one inside another; else a new one. */
function pickSeries(name: string, book: BookForEdit): Pick<EditForm, 'series' | 'newSeries'> {
  const same = book.seriesOptions.filter((o) => nameKey(o.title) === nameKey(name));
  const found = same.find((o) => o.topLevel) ?? same[0];
  return found ? { series: found.id, newSeries: '' } : { series: NEW_SERIES, newSeries: name };
}

/** Where Hardcover has something else than the sheet. */
export function choicesOf(form: EditForm, book: BookForEdit, details: Details): Choice[] {
  const said = saidText(details);
  const series = book.seriesOptions.find((o) => o.id === form.series)?.title ?? form.newSeries.trim();
  const here = { ...form, series: series && [series, form.number.trim() && `book ${form.number.trim()}`].filter(Boolean).join(', ') };
  const there = { title: details.title ?? '', author: details.author ?? '', series: details.series ?? '', ...said };
  return (Object.keys(LABELS) as Array<Choice['field']>)
    .filter((f) => f !== 'narrator' || !book.ebook || book.audioCover)
    .map((field) => ({ field, label: LABELS[field], there: there[field], here: here[field].trim() }))
    .filter((c) => c.there !== '' && (c.field === 'series' ? nameKey(c.there) !== nameKey(c.here) : tidy(c.field, c.there) !== tidy(c.field, c.here)));
}

/** The sheet with what was accepted. */
export function acceptChoices(form: EditForm, fields: Array<Choice['field']>, book: BookForEdit, details: Details): EditForm {
  const next = { ...form };
  const said = saidText(details);
  for (const field of fields) {
    if (field === 'title' || field === 'author') next[field] = details[field] ?? '';
    else if (field === 'series') Object.assign(next, pickSeries(details.inSeries!.name, book), { number: numberText(details.inSeries!.number ?? null) });
    else next[field] = said[field];
  }
  return next;
}

/** What only shows because Hardcover says so follows it. */
export function followSaid(form: EditForm, book: BookForEdit, before: SaidText, after: SaidText): EditForm {
  const next = { ...form };
  for (const f of DETAILS) if (book.details[f].own === null && form[f] === before[f]) next[f] = after[f];
  return next;
}
