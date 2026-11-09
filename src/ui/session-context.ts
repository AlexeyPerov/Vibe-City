// How HUD components reach the game (ARCHITECTURE §8): App.svelte sets the context once, children
// read the snapshot and act only through the bridge (commands, speed, selection, new city) and the
// tool controller (`tools.select`).

import { createContext } from 'svelte';
import type { ToolController } from '../game/tools/index.ts';
import type { UiBridge } from '../game/ui-bridge.ts';
import type { SnapshotState } from './snapshot.svelte.ts';

export interface HudContext {
  bridge: UiBridge;
  snapshot: SnapshotState;
  tools: Pick<ToolController, 'select' | 'subscribe'>;
}

export const [getHud, setHud] = createContext<HudContext>();
