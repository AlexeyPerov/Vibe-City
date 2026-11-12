// The first-prototype view of a state: everything proto-2 added removed (P2-00). `hashState` of it is
// the hash the T20 code gave the same city, which is how tests show that the proto-2 storage is
// neutral (old kinds keep their behaviour, defaults create nothing) and that a migrated v1 city kept
// its buildings, money, date and RNG (P2-07). The result is a view for hashing, not a playable state.
// It follows the lists of proto-2 parts (`PROTO2_STATE_PATHS`, `PROTO2_BUILDING_FIELDS`,
// `PROTO2_LAYERS`): a task that adds a saved field there needs no change here.

import { PROTO2_STATE_PATHS, type GameState } from './state.ts';
import { PROTO2_BUILDING_FIELDS, type Building } from './world/buildings.ts';
import { PROTO2_LAYERS } from './world/world.ts';

type Obj = Record<string, unknown>;

export function v1Projection(state: GameState): GameState {
  const view: Obj = { ...state };
  for (const path of PROTO2_STATE_PATHS) {
    // Copy the parents on the way down, so the state itself is never changed.
    let parent = view;
    for (const key of path.slice(0, -1)) {
      const child: Obj = { ...(parent[key] as Obj) };
      parent[key] = child;
      parent = child;
    }
    delete parent[path[path.length - 1]!];
  }
  const world: Obj = { ...state.world };
  for (const layer of PROTO2_LAYERS) delete world[layer];
  view.world = world;
  view.buildings = state.buildings.map((b) => {
    const record: Partial<Building> = { ...b };
    for (const field of PROTO2_BUILDING_FIELDS) delete record[field];
    return record;
  });
  return view as unknown as GameState;
}
