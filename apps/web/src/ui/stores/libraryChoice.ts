/** What is chosen on the Library page: the filters until Bard is closed, the order also after that. */
import { writable, type Writable } from 'svelte/store';
import { LIBRARY_SORT_KEY } from '../../platform/web/storageKeys';
import { EVERYTHING, LIBRARY_ORDER, parseSort, sortText, type LibraryChoice, type LibrarySort } from '../libraryChoice';
import { persistedStore } from './playerPrefs';

export const libraryChoice: Writable<LibraryChoice> = writable(EVERYTHING);
export const librarySort: Writable<LibrarySort> = persistedStore<LibrarySort>(LIBRARY_SORT_KEY, LIBRARY_ORDER, parseSort, sortText);
