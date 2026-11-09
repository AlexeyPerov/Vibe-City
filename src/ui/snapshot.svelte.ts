// The latest UiSnapshot as Svelte state (ARCHITECTURE §8). The bridge replaces the snapshot as a
// whole (≤ 10 Hz), so it is raw state: no deep proxies, components read `snapshot.current.*`.

import type { UiBridge, UiSnapshot } from '../game/ui-bridge.ts';

export interface SnapshotState {
  readonly current: UiSnapshot;
  dispose(): void;
}

export function createSnapshotState(bridge: UiBridge): SnapshotState {
  let current = $state.raw(bridge.snapshot);
  const unsubscribe = bridge.subscribe((snapshot) => {
    current = snapshot;
  });
  return {
    get current() {
      return current;
    },
    dispose: unsubscribe,
  };
}
