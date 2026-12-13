// What power and water are made of (GAME_DESIGN proto-3 §14, proto-4 §2): who produces and consumes them, in SC4
// units (power in MWh and water in m³ a month), and the rolling blackout that shares too little power out. The
// networks that carry them are elsewhere: power grids (power-grid.ts, P4-01) and, until P4-02, the proto-3 road
// network for water (utilities.ts). Re-exported by utilities.ts, so callers keep one import.

import { BALANCE } from '../config/balance.ts';
import { burnsWaste, catalogSpec, placeableSpec, producesFor } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { stageUse, type StagedBuilding } from './stages.ts';
import { monthIndexOf } from './clock.ts';
import { fundingEffect, fundingOf, kindStrikeFactor, wholeUnits } from './funding.ts';
import { ordinanceFactor } from './ordinances.ts';
import { agedUnits, wearOutputFactor } from './wear.ts';

export type Resource = 'power' | 'water';

/** A rolling blackout of one month (BALANCE §14 P, AP-24): the part of a grid the power shortfall leaves dark. */
export interface Blackout {
  /** Index of the month it is for (`monthIndexOf`): the window's place in the ring follows it. */
  month: number;
  /** Where the window starts, as a share of the ring (0..1). */
  phase: number;
  /** Consumers left dark and what they would draw (at least the shortfall). */
  dark: number;
  cut: number;
}

/** Distribution of one resource over a network, in MWh (power) or m³ (water) a month. */
export interface ResourceFlow {
  /** Output of the working producers. */
  supply: number;
  /** Consumption of every consumer in the network (served or not). */
  demand: number;
  /** What upgrades may still take (T08): max(0, supply − demand) of the network; for the city, the sum over grids. */
  spare: number;
  /** Producers that work (have road access and output; pumps also need power). */
  producers: number;
  /** Consumers in the network and how many of them are served. */
  consumers: number;
  served: number;
  /** Top-left tile of the first consumer left without the resource (camera focus), if any. */
  firstUnserved: TileIndex | null;
  /** Power short of demand with a working plant: the month's rolling blackout; `null` otherwise (and for water). */
  blackout: Blackout | null;
}

/** What a building produces for the networks: a utility its resource, the waste-to-energy plant power (P3-09). */
export function producedBy(b: Pick<Building, 'kind'>): Resource | null {
  return producesFor(b.kind) ?? (burnsWaste(b.kind) ? 'power' : null);
}

/**
 * What a producer gives its network of `resource` a month while it works (P3-10): a power plant its catalog output
 * (MWh) × the `output` curve of its own funding (AP-17: 50 % gives half, nothing above 100 %), whole MWh; the water
 * tower and pump their output (m³) × the same curve of the water department's level (AP-37); the waste-to-energy
 * plant its `output` MWh of this month — what it burnt last month (AP-16), its funding already in it. Each × its output
 * by share of life (`wearOutputFactor`, `agedUnits`, P4-03) and × the strike of its department (P4-05; the waste-to-energy
 * plant's strike is already in what it burnt). 0 for anything else.
 */
export function producerSupply(state: GameState, b: Pick<Building, 'kind' | 'output' | 'funding' | 'wear'>, resource: Resource): number {
  if (producedBy(b) !== resource) return 0;
  const age = wearOutputFactor(b);
  if (burnsWaste(b.kind)) return agedUnits(b.output, age);
  const spec = catalogSpec(b.kind);
  if (!spec?.output) return 0;
  // A strike of its department (power: plants; water: pumps and towers, P4-05) leaves 20 %.
  return agedUnits(wholeUnits(spec.output.amount, fundingEffect(spec.kind, fundingOf(state, b)) * kindStrikeFactor(state, b.kind)), age);
}

/** What the ordinances do to every consumer's use of `resource` now: Power / Water Conservation × 0.9 (P3-10). */
export function consumptionFactor(state: GameState, resource: Resource): number {
  return ordinanceFactor(state, resource);
}

/**
 * What an `active` building draws of `resource` a month, in MWh or m³ (0: not a consumer), × `factor` — the
 * ordinances (`consumptionFactor`). R/C/I by capacity and stage (`stageUse`, AP-57: power from stage 1, water from
 * the stage its type needs it); civic buildings and utilities their catalog use (a pump draws power); construction and abandoned
 * buildings draw nothing. Pass a modified copy (`{ ...b, level: 2 }`) to price an upgrade (T08).
 */
export function consumptionOf(b: StagedBuilding & Pick<Building, 'state'>, resource: Resource, factor = 1): number {
  if (b.state !== 'active') return 0;
  if (isZoneKey(b.kind)) return stageUse(b, resource) * factor;
  const spec = placeableSpec(b.kind);
  return (resource === 'power' ? spec.powerUse : spec.waterUse) * factor;
}

/** The month a recompute now is for: at a month close (the last day) the coming one, mid-month the current one. */
export function blackoutMonth(state: GameState): number {
  return monthIndexOf(state.tick + 1);
}

/** Where the blackout window of month `month` starts, as a share of the ring: `frac(month · stride)`. */
export function blackoutPhase(month: number): number {
  const x = month * BALANCE.blackout.stride;
  return x - Math.floor(x);
}

/**
 * The rolling blackout (BALANCE §14 P, AP-24): which of `consumers` (positions in `state.buildings` with their `use`)
 * go dark so that the rest draw at most `supply`. Since proto-4 it runs in each power grid on its own consumers
 * (P4-D05). The consumers stand in a ring by anchor tile (row by row, then id), each on an arc as long as its use;
 * the window of length `demand − supply` starts at `blackoutPhase(month)` of the ring, and every consumer whose arc
 * meets it goes dark — at least the shortfall, never more than the window plus two arcs. Marks `served` (0 dark,
 * 1 served) and returns the blackout with the first dark consumer.
 */
export function rollingBlackout(
  state: GameState,
  consumers: readonly number[],
  use: Float64Array,
  demand: number,
  supply: number,
  served: Int8Array,
): { blackout: Blackout; first: number | null } {
  const { buildings, world } = state;
  // The ring: consumers by anchor tile. Footprints never overlap, so anchors are unique — one pass over the tiles orders
  // them without a sort (P4-09: a sort with a comparator was ~2 ms of a recompute on a short 128×128).
  const byTile = new Int32Array(world.width * world.height).fill(-1);
  for (const k of consumers) byTile[buildings[k]!.y * world.width + buildings[k]!.x] = k;
  const ring: number[] = [];
  for (let i = 0; i < byTile.length; i++) if (byTile[i]! >= 0) ring.push(byTile[i]!);
  const month = blackoutMonth(state);
  const phase = blackoutPhase(month);
  const start = phase * demand;
  const end = start + (demand - supply);
  // The window [start, end) may run past the ring's end and on from 0: [0, end − demand).
  const wrap = end - demand;
  let at = 0;
  let dark = 0;
  let cut = 0;
  let first: number | null = null;
  for (const k of ring) {
    const u = use[k]!;
    const from = at;
    const to = at + u;
    at = to;
    const meets = (from < end && to > start) || (wrap > 0 && from < wrap);
    served[k] = meets ? 0 : 1;
    if (!meets) continue;
    dark += 1;
    cut += u;
    first ??= k;
  }
  return { blackout: { month, phase, dark, cut }, first };
}
