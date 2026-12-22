/** Plan 1.6 Task 4: what the fields of the edit sheet mean. Pure. */
import type { BookForEdit } from '../app/services';
import type { EditChange, SeriesRef } from '../core/library/edits';

/** The fields as they are on screen. */
export interface EditForm {
  title: string;
  author: string;
  /** A series' id, `NO_SERIES` or `NEW_SERIES`. */
  series: string;
  newSeries: string;
  number: string;
}

/** Values of the series picker that are no id: Drive's ids have no colon. */
export const NO_SERIES = '';
export const NEW_SERIES = 'new:';

export type FormField = 'title' | 'author' | 'series' | 'number';

export interface ReadForm {
  /** Only what differs from the book as it was loaded; `null` where that is the original. */
  change: EditChange;
  /** Fields that can't be saved like this, with the reason. They are not in `change`. */
  errors: Partial<Record<FormField, string>>;
  /** Fields that show the original. */
  original: Record<FormField, boolean>;
}

const numberText = (n: number | null): string => (n === null ? '' : String(n));

/** The fields filled with what the book has now, or had originally. */
export function formOf(book: BookForEdit, which: 'current' | 'original'): EditForm {
  return {
    title: book.title[which],
    author: book.author[which],
    series: book.series[which]?.id ?? NO_SERIES,
    newSeries: '',
    number: numberText(book.seriesIndex[which]),
  };
}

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

const nameKey = (title: string): string => title.trim().normalize('NFC').toLowerCase();

/**
 * `topLevel`: the top-level series there are now; those the book was loaded
 * with count too. `newId`: the id for a series that isn't there yet.
 */
export function readForm(form: EditForm, book: BookForEdit, topLevel: SeriesRef[], newId: string): ReadForm {
  const change: EditChange = {};
  const errors: ReadForm['errors'] = {};

  const text = (field: 'title' | 'author'): { value: string } | null | undefined =>
    changeTo(form[field].trim(), { original: book[field].original.trim(), current: book[field].current.trim() });

  const title = text('title');
  if (title && title.value === '') errors.title = 'Enter a title.';
  else if (title !== undefined) change.title = title;

  const author = text('author');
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

  return {
    change,
    errors,
    original: {
      title: form.title.trim() === book.title.original.trim(),
      author: form.author.trim() === book.author.original.trim(),
      series: form.series === (book.series.original?.id ?? NO_SERIES),
      number: number === book.seriesIndex.original,
    },
  };
}
