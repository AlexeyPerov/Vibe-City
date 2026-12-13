// Networks section of the gallery (P4-06): everything proto-4 draws, laid out in bands on one ground, pure (no
// Babylon) so its contents are unit-tested:
// - power lines on a small world of their own: a straight run, a corner, a T, a line ending by a zone, a line jumping a
//   road (the chunk layer's own geometry, `buildNetworksChunk`);
// - pipes as the Underground view draws them (`buildUnderground`): straight, corner, T, crossing, a broken tile, a
//   water building's outline;
// - the look of age of a plant and of water buildings, 100 / below 50 / below 10 %;
// - ruins: a plant and the waste-to-energy plant that exploded, a school and a pump in a sinkhole, the crater of a home;
// - the water treatment plant, new and worn.

import { placeableSpec } from '../core/config/civic.ts';
import { PipeCode, PowerLineCode, createWorld, type World } from '../core/world/world.ts';
import { RoadType, ZoneType } from '../core/types.ts';
import type { Building } from '../core/world/buildings.ts';
import { placedKey, zoneKey, type BuildingKey, type PlaceableKind } from '../procgen/buildings/index.ts';
import type { Caption } from './layout.ts';

/** Side of the small worlds the lines and pipes are drawn on (tiles). */
export const NETWORK_WORLD = { w: 30, h: 7 } as const;
/** Where the bands start along Z. */
const LINES_Z = 0;
const PIPES_Z = 9;
const WEAR_Z = 18;
const RUINS_Z = 25;
const TREATMENT_Z = 32;

export interface NetworksBuilding {
  key: BuildingKey;
  x: number;
  z: number;
  first: string;
  second: string;
}

export interface NetworksLayout {
  /** The power line world, drawn at (0, `linesZ`): its line, road and zone tiles. */
  lines: World;
  linesZ: number;
  /** The pipe world, drawn at (0, `pipesZ`), with the water buildings standing on it. */
  pipes: World;
  pipesZ: number;
  /** Water buildings on the pipe world (outlined on the Underground view), in its own coordinates. */
  pipeBuildings: Pick<Building, 'kind' | 'x' | 'y' | 'w' | 'h'>[];
  buildings: NetworksBuilding[];
  captions: Caption[];
}

function line(world: World, x0: number, y0: number, x1: number, y1: number): void {
  for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) world.powerLine[y * world.width + x] = PowerLineCode.Line;
  }
}

function pipe(world: World, x0: number, y0: number, x1: number, y1: number, code: number = PipeCode.Pipe): void {
  for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++) {
    for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) world.pipe[y * world.width + x] = code;
  }
}

/** The power line examples: a straight run, a corner, a T, an end by a zone, a jump over a road. */
function lineWorld(): World {
  const w = createWorld(NETWORK_WORLD.w, NETWORK_WORLD.h);
  line(w, 0, 1, 6, 1); // straight
  line(w, 8, 1, 11, 1); // corner: east then south
  line(w, 11, 1, 11, 5);
  line(w, 13, 3, 19, 3); // T: a run with a branch north
  line(w, 16, 0, 16, 3);
  line(w, 21, 2, 24, 2); // an end by a zone (zone tiles east of it)
  for (let y = 1; y <= 3; y++) for (let x = 25; x <= 26; x++) w.zone[y * w.width + x] = ZoneType.R;
  line(w, 21, 5, 23, 5); // a jump over a two-lane gap of road
  for (let y = 4; y <= 6; y++) for (const x of [24, 25]) w.road[y * w.width + x] = RoadType.Road;
  line(w, 26, 5, 29, 5);
  return w;
}

/** The pipe examples: straight, corner, T, crossing, a broken tile, a pump on a pipe. */
function pipeWorld(): World {
  const w = createWorld(NETWORK_WORLD.w, NETWORK_WORLD.h);
  pipe(w, 0, 1, 5, 1); // straight
  pipe(w, 7, 1, 10, 1); // corner
  pipe(w, 10, 1, 10, 4);
  pipe(w, 12, 3, 17, 3); // T
  pipe(w, 14, 0, 14, 3);
  pipe(w, 19, 0, 19, 6); // crossing
  pipe(w, 17, 5, 22, 5);
  pipe(w, 24, 2, 29, 2); // with a broken tile
  pipe(w, 26, 2, 26, 2, PipeCode.Broken);
  pipe(w, 24, 3, 24, 5); // down to a pump
  return w;
}

/** The whole section (see the header). `seed`: the variant of every building. */
export function layoutNetworks(seed: number): NetworksLayout {
  const buildings: NetworksBuilding[] = [];
  const captions: Caption[] = [];
  const caption = (z: number, text: string, detail: string): void => {
    captions.push({ kind: 'band', text, detail, x: -1.5, z: z + 0.5 });
  };
  let x = 0;
  const put = (key: BuildingKey, z: number, first: string, second: string): void => {
    buildings.push({ key, x, z, first, second });
    x += key.w + 1;
  };
  caption(LINES_Z, 'Power lines', 'straight, corner, T, end by a zone, over a road');
  caption(PIPES_Z, 'Pipes (Underground view)', 'straight, corner, T, crossing, broken, a pump');
  // Wear: as new, below 50 %, below 10 %.
  caption(WEAR_Z, 'Wear', 'condition 100 / < 50 / < 10 %');
  for (const kind of ['coal_plant', 'wind_turbine', 'water_pump', 'water_tower'] as const satisfies readonly PlaceableKind[]) {
    for (const wear of [0, 1, 2] as const) {
      const key: BuildingKey = wear === 0 ? placedKey(kind, seed) : { ...placedKey(kind, seed), wear };
      put(key, WEAR_Z, kind.replace('_', ' '), wear === 0 ? 'as new' : wear === 1 ? '< 50 %' : '< 10 %');
    }
  }
  x = 0;
  caption(RUINS_Z, 'Ruins', 'exploded, sinkhole');
  put({ ...placedKey('coal_plant', seed, 'abandoned'), ruin: 'explosion' }, RUINS_Z, 'coal plant', 'exploded');
  put({ ...placedKey('waste_to_energy', seed, 'abandoned'), ruin: 'explosion' }, RUINS_Z, 'waste-to-energy', 'exploded');
  put({ ...placedKey('primary_school', seed, 'abandoned'), ruin: 'sinkhole' }, RUINS_Z, 'school', 'sinkhole');
  put({ ...placedKey('water_pump', seed, 'abandoned'), ruin: 'sinkhole' }, RUINS_Z, 'pump', 'sinkhole');
  put({ ...zoneKey('R', 2, seed, 'abandoned'), ruin: 'sinkhole' }, RUINS_Z, 'home', 'sinkhole');
  put({ ...zoneKey('C', 4, seed, 'abandoned', [2, 2]), ruin: 'sinkhole' }, RUINS_Z, 'offices 2×2', 'sinkhole');
  x = 0;
  caption(TREATMENT_Z, 'Water treatment plant', `${placeableSpec('water_treatment').w}×${placeableSpec('water_treatment').h}`);
  put(placedKey('water_treatment', seed), TREATMENT_Z, 'treatment plant', 'as new');
  put({ ...placedKey('water_treatment', seed), wear: 2 }, TREATMENT_Z, 'treatment plant', '< 10 %');
  put({ ...placedKey('water_treatment', seed, 'abandoned'), ruin: 'sinkhole' }, TREATMENT_Z, 'treatment plant', 'sinkhole');
  return {
    lines: lineWorld(),
    linesZ: LINES_Z,
    pipes: pipeWorld(),
    pipesZ: PIPES_Z,
    pipeBuildings: [{ kind: 'water_pump', x: 24, y: 6, w: 1, h: 1 }],
    buildings,
    captions,
  };
}

/** Points the "Reset view" framing keeps on screen. */
export function networksViewPoints(layout: NetworksLayout, height: number): number[][] {
  let maxX: number = NETWORK_WORLD.w;
  let maxZ = TREATMENT_Z + 1;
  for (const b of layout.buildings) {
    maxX = Math.max(maxX, b.x + b.key.w);
    maxZ = Math.max(maxZ, b.z + b.key.h);
  }
  return [
    [-2, 0, -1],
    [maxX, 0, -1],
    [-2, 0, maxZ],
    [maxX, height, maxZ],
  ];
}
