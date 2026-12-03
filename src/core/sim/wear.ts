// Wear of plants and water buildings (GAME_DESIGN proto-4 §6, P4-03; DECISIONS P4-D08, AP-29, AP-30). A building
// with a life (`PlaceableSpec.life`) uses up a share of it every month close: `Building.wear`, in millionths. The
// speed is the funding factor × the load factor of the SC4 tables (BALANCE §5, §14 P), linear between their points;
// with the share its output falls and its upkeep grows by two more tables — the power plants' (and the
// waste-to-energy plant's) and the water buildings'. At the end a power plant explodes into a ruin (`explosion`),
// the wind turbine and the water buildings stop and wait to be replaced (В2 «б»). The month close calls
// `wearMonthly` right before utilities (DECISIONS P4-D16: the load of the last recompute, then the networks see the
// aged output and the ruin in the same close); the output and upkeep factors are read by `producerSupply` and
// `buildingUpkeepOf`, and the forecast runs the same steps forward (`projectWear`), so they all agree.

import type { TablePoint } from '../config/balance-proto4.ts';
import { BALANCE } from '../config/balance.ts';
import { catalogSpec } from '../config/civic.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import type { SimSystem } from './tick.ts';
import type { BuildingKind } from '../types.ts';
import { footprintTiles, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { fundingOf } from './funding.ts';
import { emitNotification } from './notifications.ts';
import { distributePower, gridOf } from './power-grid.ts';
import { producerSupply } from './resources.ts';
import { distributeWater, footprintWater, waterNetworkOf } from './water-grid.ts';

const W = BALANCE.wear;

/** Which tables a kind wears by: the power plants' (the waste-to-energy plant too, P4-D04) or the water buildings'. */
export type WearTable = 'power' | 'water';

/** `points` at `x`: linear between neighbouring points, the end values beyond them (AP-29). */
export function tableAt(points: readonly TablePoint[], x: number): number {
  const first = points[0]!;
  if (x <= first[0]) return first[1];
  for (let k = 1; k < points.length; k++) {
    const [x1, y1] = points[k]!;
    if (x > x1) continue;
    const [x0, y0] = points[k - 1]!;
    return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return points[points.length - 1]![1];
}

/** The tables of `kind`, `null` for a kind that does not wear (no `life`). */
export function wearTableOf(kind: BuildingKind | string): WearTable | null {
  const spec = catalogSpec(kind);
  if (!spec || spec.life === null) return null;
  return spec.department === 'water' ? 'water' : 'power';
}

/** The share of life at which a kind ends (millionths): a power plant at 100 %, a water building at 110 %. */
export function wearEnd(kind: BuildingKind | string): number {
  const table = wearTableOf(kind);
  return table === null ? Number.POSITIVE_INFINITY : W.end[table];
}

/** The share of life used, 0..1.1. */
export function wearShare(b: Pick<Building, 'wear'>): number {
  return b.wear / W.scale;
}

/** Whether it has reached the end of its life: a plant that has exploded or stopped, a water building that stopped. */
export function wornOut(b: Pick<Building, 'kind' | 'wear'>): boolean {
  return b.wear >= wearEnd(b.kind);
}

/** Its output × this by its share of life (power plants 100 → 0 %, water buildings 100 → 30 → 0 %); 1 without a life. */
export function wearOutputFactor(b: Pick<Building, 'kind' | 'wear'>): number {
  const table = wearTableOf(b.kind);
  return table === null ? 1 : tableAt(W.output[table], wearShare(b));
}

/**
 * `units` of output aged by `factor` (`wearOutputFactor`): the nearest whole unit, snapped to millionths first — a new
 * plant's first months of wear do not take a unit off at once (6 000 × 0.99998 is 6 000), 6 000 × 0.92 is 5 520.
 */
export function agedUnits(units: number, factor: number): number {
  return factor >= 1 ? units : Math.round(Math.round(units * factor * 1e6) / 1e6);
}

/** Its upkeep × this by its share of life (power plants up to 300 %, water buildings up to 220 %); 1 without a life. */
export function wearUpkeepFactor(b: Pick<Building, 'kind' | 'wear'>): number {
  const table = wearTableOf(b.kind);
  return table === null ? 1 : tableAt(W.upkeep[table], wearShare(b));
}

/** Aging speed at `funding` percent and `load` (consumption / output of its network): 1 is one year of life a year. */
export function agingRate(funding: number, load: number): number {
  return tableAt(W.rate.funding, funding) * tableAt(W.rate.load, load);
}

/** One month's wear of a building with `life` years at aging speed `rate`, in millionths, whole (AP-29). */
export function monthlyWear(life: number, rate: number): number {
  return Math.round((W.scale * rate) / (life * 12));
}

/** Condition shown to the player: 100 % − the share of life, in whole percent, never below 0. */
export function conditionOf(b: Pick<Building, 'wear'>): number {
  return Math.max(0, Math.round(100 - (100 * b.wear) / W.scale));
}

/**
 * The look of its age (P4-06): 0 — as new (condition 50 % or more), 1 — aging (below 50 %), 2 — worn out (below
 * 10 %); 0 for a kind without a life. The renderer draws soot and rust by it; the wear step redraws a building
 * when it changes.
 */
export function wearStageOf(b: Pick<Building, 'kind' | 'wear'>): 0 | 1 | 2 {
  if (wearTableOf(b.kind) === null) return 0;
  const condition = exactCondition(b.wear);
  return condition < 10 ? 2 : condition < 50 ? 1 : 0;
}

/** Condition before rounding, for the warning thresholds. */
function exactCondition(wear: number): number {
  return 100 - (100 * wear) / W.scale;
}

/**
 * The load of the network a building wears by (AP-29): the demand of its power grid (plants, the waste-to-energy
 * plant) or water network (water buildings) over the output of its working producers, as of the last recompute;
 * 0 when the network gives nothing or it has none.
 */
export function wearLoad(state: GameState, b: Pick<Building, 'kind' | 'x' | 'y' | 'w' | 'h'>): number {
  const table = wearTableOf(b.kind);
  if (table === null) return 0;
  const net = table === 'power' ? state.stats.powerGrids[gridOf(state, b) - 1] : state.stats.waterGrids[waterNetworkOf(state, b) - 1];
  return net && net.supply > 0 ? net.demand / net.supply : 0;
}

/** Its aging speed now: its funding (own for plants, the water department's for water buildings) × its load. */
export function agingRateOf(state: GameState, b: Pick<Building, 'kind' | 'funding' | 'x' | 'y' | 'w' | 'h'>): number {
  return agingRate(fundingOf(state, b), wearLoad(state, b));
}

/** What the next month close adds to its wear (millionths): 0 for a kind without a life, a ruin or one at its end. */
export function nextWear(state: GameState, b: Building): number {
  const spec = catalogSpec(b.kind);
  if (!spec || spec.life === null || b.state !== 'active' || wornOut(b)) return 0;
  return Math.min(wearEnd(b.kind) - b.wear, monthlyWear(spec.life, agingRateOf(state, b)));
}

/** Years left to the end of its life at the speed it ages now; `null` without a life, 0 at the end. */
export function yearsLeft(state: GameState, b: Building): number | null {
  const spec = catalogSpec(b.kind);
  if (!spec || spec.life === null) return null;
  if (wornOut(b)) return 0;
  const step = monthlyWear(spec.life, agingRateOf(state, b));
  if (step <= 0) return null;
  return Math.ceil((wearEnd(b.kind) - b.wear) / step) / 12;
}

/** What the UI shows of a building's wear (inspector, station window — P4-07). */
export interface WearInfo {
  /** 100 % − share of life, whole percent. */
  condition: number;
  /** Share of life used, 0..1.1. */
  share: number;
  /** Output factor now (1: as new). */
  output: number;
  /** Upkeep factor now (1: as new). */
  upkeep: number;
  /** Load of its network, 0..∞ (consumption / output). */
  load: number;
  /** Aging speed now (1: a year of life a year). */
  rate: number;
  /** Years left at this speed; `null` when it does not age. */
  yearsLeft: number | null;
  /** It reached its end: exploded (a ruin) or stopped. */
  ended: boolean;
}

/** The wear of `b` for the UI, `null` for a kind without a life. */
export function wearInfo(state: GameState, b: Building): WearInfo | null {
  if (wearTableOf(b.kind) === null) return null;
  return {
    condition: conditionOf(b),
    share: wearShare(b),
    output: wearOutputFactor(b),
    upkeep: wearUpkeepFactor(b),
    load: wearLoad(state, b),
    rate: agingRateOf(state, b),
    yearsLeft: b.state === 'active' ? yearsLeft(state, b) : 0,
    ended: b.state !== 'active' || wornOut(b),
  };
}

/** A power plant at the end of its life explodes (AP-30): a ruin with cause `explosion`, no work, output or upkeep. */
function explode(state: GameState, ctx: ApplyContext, b: Building): void {
  b.state = 'abandoned';
  b.abandonCause = 'explosion';
  for (const i of footprintTiles(state.world, b)) markTileDirty(ctx.changes.dirty, state.world, 'buildings', i);
  ctx.changes.buildingsChanged.push(b.id);
  ctx.events.push({ kind: 'plantExploded', buildingId: b.id, rect: { x: b.x, y: b.y, w: b.w, h: b.h } });
}

/**
 * The month close step (DECISIONS P4-D16, right before utilities): every active building with a life ages by its
 * funding and the load of its network as of the last recompute (`nextWear`). One that reaches its end explodes
 * (power plants and the waste-to-energy plant, `plant_exploded`) or stops (the wind turbine, water buildings,
 * `utility_worn_out`); the utilities step that follows shares the networks out without it. Crossing a condition of
 * `warnConditions` (25 %, 10 %) warns once (`utility_aging`).
 */
export function wearMonthly(state: GameState, ctx: ApplyContext): void {
  for (const b of state.buildings) {
    const spec = catalogSpec(b.kind);
    if (!spec || spec.life === null || b.state !== 'active') continue;
    // A plant set to its end by `debugSetWear` explodes at this close; one that stopped stays as it is.
    if (wornOut(b) && !spec.explodes) continue;
    const before = exactCondition(b.wear);
    const stage = wearStageOf(b);
    b.wear += nextWear(state, b);
    // Its look of age changed (P4-06): redraw it.
    if (wearStageOf(b) !== stage) {
      for (const i of footprintTiles(state.world, b)) markTileDirty(ctx.changes.dirty, state.world, 'buildings', i);
      ctx.changes.buildingsChanged.push(b.id);
    }
    const tile = b.y * state.world.width + b.x;
    if (wornOut(b)) {
      if (spec.explodes) {
        explode(state, ctx, b);
        emitNotification(state, ctx, 'plant_exploded', { kind: b.kind }, { tile });
      } else {
        ctx.changes.buildingsChanged.push(b.id);
        emitNotification(state, ctx, 'utility_worn_out', { kind: b.kind }, { tile });
      }
      continue;
    }
    const after = exactCondition(b.wear);
    const crossed = W.warnConditions.filter((c) => before > c && after <= c);
    if (crossed.length > 0) emitNotification(state, ctx, 'utility_aging', { kind: b.kind, condition: Math.min(...crossed) }, { tile });
  }
}

/** One building's wear after a projected month close. */
export interface ProjectedWear {
  wear: number;
  /** It exploded at this close or before: a ruin from then on. */
  ruin: boolean;
}

/**
 * The wear of every aging building after each of the next `months` closes (the forecast, P4-03), by position in
 * `state.buildings`: the closes of an unchanged city, as `wearMonthly` will run them. Each close ages a building by
 * the load of its network as the previous recompute left it — the demand of now over what its working producers
 * give at the wear they have then (older plants give less, a ruin nothing). Read-only.
 */
export function projectWear(state: GameState, months: number): Map<number, ProjectedWear>[] {
  const { buildings, world } = state;
  interface Item {
    k: number;
    b: Building;
    life: number;
    explodes: boolean;
    funding: number;
    /** Its network: `p` + grid or `w` + network; '' for none. */
    net: string;
    /** It gives that network something now (`producerSupply` counts from its wear then). */
    producer: boolean;
    wear: number;
    ruin: boolean;
  }
  const items: Item[] = [];
  for (let k = 0; k < buildings.length; k++) {
    const b = buildings[k]!;
    const spec = catalogSpec(b.kind);
    if (!spec || spec.life === null || b.state !== 'active') continue;
    items.push({ k, b, life: spec.life, explodes: spec.explodes, funding: fundingOf(state, b), net: '', producer: false, wear: b.wear, ruin: false });
  }
  if (items.length === 0 || months <= 0) return Array.from({ length: Math.max(0, months) }, () => new Map());

  const power = distributePower(state);
  const water = distributeWater(state, power.served);
  const demand = new Map<string, number>();
  const rest = new Map<string, number>();
  for (const g of power.grids) {
    demand.set(`p${g.grid}`, g.demand);
    rest.set(`p${g.grid}`, g.supply);
  }
  for (const n of water.networks) {
    demand.set(`w${n.network}`, n.demand);
    rest.set(`w${n.network}`, n.supply);
  }
  for (const it of items) {
    const table = wearTableOf(it.b.kind)!;
    if (table === 'power') {
      const g = power.labels.label[it.b.y * world.width + it.b.x] ?? 0;
      it.net = g === 0 ? '' : `p${g}`;
      it.producer = power.working[it.k] === 1;
    } else {
      const n = footprintWater(world, water.field, it.b).network;
      it.net = n === 0 ? '' : `w${n}`;
      it.producer = water.working[it.k] === 1;
    }
    // What the network has without it: its share is added back at the wear of each close.
    if (it.producer) rest.set(it.net, (rest.get(it.net) ?? 0) - producerSupply(state, it.b, table));
  }

  const out: Map<number, ProjectedWear>[] = [];
  for (let m = 0; m < months; m++) {
    const supply = new Map(rest);
    for (const it of items) {
      if (it.producer && !it.ruin) supply.set(it.net, (supply.get(it.net) ?? 0) + producerSupply(state, { ...it.b, wear: it.wear }, wearTableOf(it.b.kind)!));
    }
    const month = new Map<number, ProjectedWear>();
    for (const it of items) {
      if (!it.ruin) {
        const ended = wornOut({ kind: it.b.kind, wear: it.wear });
        if (ended && it.explodes) it.ruin = true;
        else if (!ended) {
          const s = supply.get(it.net) ?? 0;
          const load = s > 0 ? (demand.get(it.net) ?? 0) / s : 0;
          const add = Math.min(wearEnd(it.b.kind) - it.wear, monthlyWear(it.life, agingRate(it.funding, load)));
          it.wear += add;
          if (it.explodes && wornOut({ kind: it.b.kind, wear: it.wear })) it.ruin = true;
        }
      }
      month.set(it.k, { wear: it.wear, ruin: it.ruin });
    }
    out.push(month);
  }
  return out;
}

export const wearSystem: SimSystem = { name: 'wear', monthly: wearMonthly };
