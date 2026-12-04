// Save format (ARCHITECTURE §9, D-13; proto-2 ARCHITECTURE §6, proto-3 ARCHITECTURE §6): the whole
// GameState as JSON. World layers are typed arrays in base64 with their type, the building list and the
// budget history are column tables (table.ts, history-table.ts), everything else is plain JSON copied
// field by field — so state fields added later are saved without changes here, and one that JSON cannot
// hold fails `serialize` at once (the round-trip test catches it).
// Version 5 (proto-5 P5-00: the elevation layer, the map's terrain preset and water level, the developer, stage and
// facing of buildings) holds the state and is strict: every layer, building column and state part must be there and
// pass its check (core/state-check.ts). It is the only version this build reads: there are no migrations while the
// game is in active development (DECISIONS proto-3 P3-D02, P3-D10; proto-5 P5-D04) — a v1–v4 file is
// `outdated_format`, a newer one `future_version`.
// Only the building index is derived and rebuilt here; whatever else the game needs from a state
// (allocations, risks, forecast, maps) is computed from it on demand — loading closes no month, charges
// nothing and draws no random number.

import { computeStats } from '../core/sim/economy.ts';
import { stepTick } from '../core/sim/tick.ts';
import { stateIssue } from '../core/state-check.ts';
import { createNewGame, STATE_VERSION, type EconomyState, type GameState } from '../core/state.ts';
import { rebuildBuildingIndex } from '../core/world/buildings.ts';
import { createWorld, LAYER_NAMES, LAYER_TYPES, MAX_WORLD_SIDE, type LayerName, type World } from '../core/world/world.ts';
import { checkBuildings } from './buildings-check.ts';
import { corrupted, SaveError } from './errors.ts';
import { decodeHistory, encodeHistory } from './history-table.ts';
import { checkShape, copyJson, isPlainObject, sameJson, type JsonObject } from './json.ts';
import { decodeTable, encodeTable, type RecordTable } from './table.ts';
import { decodeTyped, encodeTyped, typedArrayName, type TypedBlob } from './typed.ts';

export const SAVE_FORMAT = 'city-builder-save';
/** The version this build writes and the only one it reads (the state version). */
export const SAVE_VERSION: typeof STATE_VERSION = STATE_VERSION;

/** Message of `outdated_format` (proto-3 ARCHITECTURE §6); the UI shows its own text by the code. */
export const OUTDATED_MESSAGE = 'Saved by an older version; this build cannot read it';

/** What a list of saves shows without decoding the state (live figures as of the save). */
export interface SaveSummary {
  tick: number;
  population: number;
  funds: number;
  mapWidth: number;
  mapHeight: number;
  buildings: number;
}

export interface SerializedWorld {
  width: number;
  height: number;
  layers: Record<LayerName, TypedBlob>;
}

/**
 * GameState with the world, the buildings and the budget history encoded; `buildingIndex` is derived
 * and not saved. `economy.lastMonth` stays a plain report (the newest history row again).
 */
export type SerializedState = Omit<GameState, 'world' | 'buildings' | 'buildingIndex' | 'economy'> & {
  economy: Omit<EconomyState, 'history'> & { history: RecordTable };
  buildings: RecordTable;
  world: SerializedWorld;
};

export interface SaveFileV5 {
  format: typeof SAVE_FORMAT;
  version: typeof SAVE_VERSION;
  /** ISO time of saving, set outside the core. */
  savedAt: string;
  /** City name. */
  name: string;
  /** For save lists only; loading ignores it. */
  summary: SaveSummary;
  state: SerializedState;
}

/** The current format. */
export type SaveFile = SaveFileV5;

export function summarize(state: GameState): SaveSummary {
  return {
    tick: state.tick,
    population: computeStats(state).population,
    funds: state.economy.funds,
    mapWidth: state.world.width,
    mapHeight: state.world.height,
    buildings: state.buildings.length,
  };
}

function serializeWorld(world: World): SerializedWorld {
  for (const key of Object.keys(world)) {
    if (key !== 'width' && key !== 'height' && !(LAYER_NAMES as string[]).includes(key)) {
      throw new TypeError(`serialize: world.${key} is not a layer of LAYER_TYPES`);
    }
  }
  const layers = Object.fromEntries(LAYER_NAMES.map((name) => [name, encodeTyped(world[name])]));
  return { width: world.width, height: world.height, layers: layers as Record<LayerName, TypedBlob> };
}

/** A save of `state` (not aliased: later changes of the state do not reach the file). */
export function serialize(state: GameState, savedAt: string): SaveFileV5 {
  const { world, buildings, buildingIndex: _derived, ...rest } = state;
  const json = copyJson(rest, '') as unknown as Omit<SerializedState, 'world' | 'buildings'>;
  json.economy.history = encodeHistory(state.economy.history, 'state.economy.history');
  return {
    format: SAVE_FORMAT,
    version: SAVE_VERSION,
    savedAt,
    name: state.meta.name,
    summary: summarize(state),
    state: { ...json, buildings: encodeTable(buildings, 'state.buildings', copyJson), world: serializeWorld(world) },
  };
}

/** JSON text of a save file → data for `deserialize`; broken JSON is `corrupted`. */
export function parseSaveText(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw corrupted('Not valid JSON');
  }
}

/** Pretty JSON: dev saves and exports are files people open. */
export function saveFileText(file: SaveFile): string {
  return JSON.stringify(file, null, 2);
}

interface Template {
  /** The JSON part of a state; `lastMonth` is `null`, dictionaries are empty. */
  state: JsonObject;
  /** A closed month (`lastMonth` of a loaded state, when present, must look like it). */
  report: JsonObject;
}

let template: Template | null = null;

/**
 * Shape every loaded state must have, taken from a small game after its first month so that `history`
 * has a report to compare with. Dictionaries (`flags`, `cooldowns`) are emptied: any keys are fine.
 */
function stateTemplate(): Template {
  if (!template) {
    const game = createNewGame({ seed: 1, size: 32 });
    for (let i = 0; i < 30; i++) stepTick(game, []);
    const report = game.economy.lastMonth;
    if (!report) throw new Error('stateTemplate: the first month did not close');
    game.economy.lastMonth = null;
    game.flags = {};
    game.cooldowns = {};
    const { world: _w, buildings: _b, buildingIndex: _i, ...rest } = game;
    const state = copyJson(rest, '') as JsonObject;
    const reportShape = copyJson(report, '') as JsonObject;
    const history = (state.economy as JsonObject).history as JsonObject[];
    history[0] = reportShape;
    template = { state, report: reportShape };
  }
  return template;
}

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

function checkState(state: JsonObject): void {
  const t = stateTemplate();
  checkShape(t.state, state, 'state');
  const { lastMonth } = state.economy as JsonObject;
  if (lastMonth !== null) checkShape(t.report, lastMonth, 'state.economy.lastMonth');
  if (state.version !== SAVE_VERSION) throw corrupted(`state.version: expected ${SAVE_VERSION}`);
  if (!isUint32(state.tick)) throw corrupted('state.tick: expected a whole number ≥ 0');
  if (!isUint32((state.meta as JsonObject).seed)) throw corrupted('state.meta.seed: expected a uint32');
  const rng = state.rng as unknown[];
  if (rng.length !== 4 || !rng.every(isUint32)) throw corrupted('state.rng: expected four uint32 words');
  for (const [key, kind] of [['flags', 'boolean'], ['cooldowns', 'number']] as const) {
    const dict = state[key] as JsonObject;
    for (const name of Object.keys(dict)) {
      if (typeof dict[name] !== kind) throw corrupted(`state.${key}.${name}: expected a ${kind}`);
    }
  }
}

function deserializeWorld(data: unknown): World {
  if (!isPlainObject(data) || !isPlainObject(data.layers)) throw corrupted('state.world: expected { width, height, layers }');
  const { width, height, layers } = data;
  for (const side of [width, height]) {
    if (typeof side !== 'number' || !Number.isInteger(side) || side < 1 || side > MAX_WORLD_SIDE) {
      throw corrupted(`state.world: map side must be 1..${MAX_WORLD_SIDE}`);
    }
  }
  const world = createWorld(width as number, height as number);
  const unknown = Object.keys(layers).find((name) => !(LAYER_NAMES as string[]).includes(name));
  if (unknown !== undefined) throw corrupted(`state.world.layers.${unknown}: unknown layer`);
  for (const name of LAYER_NAMES) {
    const path = `state.world.layers.${name}`;
    if (!Object.hasOwn(layers, name)) throw corrupted(`${path}: missing`);
    const values = decodeTyped(layers[name], path, {
      type: typedArrayName(LAYER_TYPES[name]),
      length: world.width * world.height,
    });
    (world[name] as { set(values: ArrayLike<number>): void }).set(values);
  }
  return world;
}

/**
 * The version of save data, checked: a whole number ≥ 0. Not a Vibe City save is `unknown_format`.
 * The save list and the loader share it, so they agree on what is outdated.
 */
export function saveVersionOf(data: unknown): number {
  if (!isPlainObject(data) || data.format !== SAVE_FORMAT) {
    throw new SaveError('unknown_format', 'Not a Vibe City save');
  }
  const { version } = data;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw corrupted('version: expected a whole number');
  }
  return version;
}

/**
 * A GameState from save data (parsed JSON, IndexedDB record, …): checks the format and version, the
 * shape and consistency of everything, restores derived indexes; `data` is never changed. Errors are
 * `SaveError` with `unknown_format`, `outdated_format` (an older version: no migrations, P3-D02),
 * `future_version` or `corrupted`; nothing is returned then, so a caller's current game stays as it was.
 */
export function deserialize(data: unknown): GameState {
  const version = saveVersionOf(data);
  if (version > SAVE_VERSION) {
    throw new SaveError('future_version', `Save version ${version} is newer than this build reads (${SAVE_VERSION})`);
  }
  if (version < SAVE_VERSION) throw new SaveError('outdated_format', `${OUTDATED_MESSAGE} (version ${version}, this build reads ${SAVE_VERSION})`);
  const source = (data as JsonObject).state;
  if (!isPlainObject(source)) throw corrupted('state: expected an object');

  const { world: worldData, buildings: table, ...encoded } = source;
  const world = deserializeWorld(worldData);
  const buildings = checkBuildings(decodeTable(table, 'state.buildings'), world);
  // New objects on the way down: `data` itself is never changed.
  const { economy } = encoded;
  const restData = isPlainObject(economy)
    ? { ...encoded, economy: { ...economy, history: decodeHistory(economy.history, 'state.economy.history') } }
    : encoded;
  checkState(restData);
  const rest = structuredClone(restData) as unknown as Omit<GameState, 'world' | 'buildings' | 'buildingIndex'>;
  const maxId = buildings.at(-1)?.id ?? 0;
  if (!Number.isInteger(rest.nextBuildingId) || rest.nextBuildingId <= maxId) {
    throw corrupted(`state.nextBuildingId: must be above the last building id ${maxId}`);
  }

  const state: GameState = { ...rest, world, buildings, buildingIndex: new Map() };
  const issue = stateIssue(state);
  if (issue) throw corrupted(issue);
  rebuildBuildingIndex(state);
  // `lastMonth` is the same record as the newest history entry (economy.ts): keep it one object.
  const newest = state.economy.history.at(-1);
  if (state.economy.lastMonth && newest && sameJson(newest, state.economy.lastMonth)) state.economy.lastMonth = newest;
  return state;
}
