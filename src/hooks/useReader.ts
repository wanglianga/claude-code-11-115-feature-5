import { useSyncExternalStore } from 'react';
import { store, type ReaderState } from '../state/readerStore';

export function useReader(): ReaderState {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
