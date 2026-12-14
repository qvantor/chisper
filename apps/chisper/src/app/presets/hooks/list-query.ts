import React from 'react';
import { debounceTime, distinctUntilChanged, map } from 'rxjs';
import { PrimitiveBS, useObservable } from '@chisper/rxjs-react';

// What the lists of the browser (the presets, the packs) share: the search, the state of the query of a list

const SEARCH_DEBOUNCE_MS = 300;

// the search of a list of the browser as typed, kept while the browser is closed (its field shows it: a key renders the
// field alone), and the search the list takes: trimmed, once the typing pauses
export const useSearch = () => {
  const [$search] = React.useState(() => new PrimitiveBS<string>(''));
  const q = useObservable(
    React.useMemo(
      () =>
        $search.pipe(
          map((text) => text.trim()),
          distinctUntilChanged(),
          debounceTime(SEARCH_DEBOUNCE_MS)
        ),
      [$search]
    ),
    ''
  );
  return [$search, q] as const;
};

interface QueryState {
  isError: boolean;
  isFetching: boolean;
}

// a query of a list that failed, asked again: the list loads
export const refetching = ({ isError, isFetching }: QueryState) => isError && isFetching;

// what asks a query that failed again (undefined: it didn't fail, or it is asked again)
export const failed = ({ isError, isFetching }: QueryState, again: () => unknown) =>
  isError && !isFetching ? () => void again() : undefined;
