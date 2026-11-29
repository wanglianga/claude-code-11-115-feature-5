import { useSyncExternalStore } from 'react';
import { readalong, type ReadalongState } from '../state/readalongStore';

export function useReadalong(): ReadalongState {
  return useSyncExternalStore(readalong.subscribe, readalong.getSnapshot);
}
