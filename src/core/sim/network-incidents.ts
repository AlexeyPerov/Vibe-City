// Mini-disasters of the networks (GAME_DESIGN proto-4 §8, P4-05; DECISIONS P4-D10, AP-34, AP-35; BALANCE §5, §28 P):
// an underfunded network is dangerous, as in SC4.
// - Sparks: with the power department below `spark.below` (50 %), every power line tile sparks a month with
//   `spark.perTile · (below − f) / below` (AP-34: 100 tiles at 0 % — one a month, 50 tiles at 40 % — one in ten). A
//   spark tries to set fire to one active R/C/I with a footprint tile within `spark.reach` (1, Chebyshev) of it,
//   picked by a draw; at most `spark.firesPerMonth` (1) such fires a month, apart from the limit of the month's local
//   fires. The fire is a local fire of proto-3 (`fires.ts`): it goes out with the extinguish chance of the fire field on
//   the building, otherwise the building burns out (`burnBuilding`). With local fires off (the New City option) a
//   spark lights nothing.
// - Bursts: with the water department below `burst.below` (50 %), every whole pipe tile bursts a month with
//   `burst.perTile · (below − f) / below`, and a whole tile beside (by side) a tile already broken at the start of the
//   close bursts with `burst.spread` (AP-35: SC4 "the neighbours burst after a while"). A broken tile (`PipeCode.Broken`)
//   carries no water. Each burst opens a sinkhole (answer B3 "в"): every building with a footprint tile within
//   `burst.reach` (1, Chebyshev) of it is wrecked — R/C/I abandoned with cause `sinkhole` (their street waste left as a
//   pile), any other building a ruin with the same cause (AP-30); roads, power lines and trees stay.
// - Repair: at a close with the water department above `repairAbove` (90 %) every broken tile is whole again; between
//   50 and 90 % broken tiles stay and no new ones break; the pipe tool relays a tile by hand.
// Every draw comes from a generator of its own seeded by the city's seed, a salt, the month and the tile (as strikes,
// P3-D14): nothing new is saved — the broken tiles are in the `pipe` layer, the ruins in the buildings — and a save /
// load in the middle of a month changes nothing. Step 6 of the month close, after the month's local fires
// (`incidentsSystem`); the networks are recomputed when a pipe broke or was repaired or a building was wrecked.

import { BALANCE } from '../config/balance.ts';
import type { LocalFireReport } from '../contracts.ts';
import { hash32, nextFloat, seedRng } from '../rng.ts';
import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import { isZoneKey, type TileIndex } from '../types.ts';
import { footprintTiles, type Building } from '../world/buildings.ts';
import { markTileDirty } from '../world/chunks.ts';
import { PipeCode, PowerLineCode } from '../world/world.ts';
import { monthIndexOf } from './clock.ts';
import { coverageField, footprintStrength, type CoverageField } from './coverage-field.ts';
import { extinguishChance } from './fires.ts';
import { burnBuilding, sinkBuilding } from './growth-actions.ts';
import type { ZoneBuilding } from './growth-rules.ts';
import { emitNotification } from './notifications.ts';
import { recomputeUtilities } from './utilities.ts';

const I = BALANCE.incidents;

/** Salts of the incident draws: "sprk", "spkp" (which building), "spkf" (the fire), "brst", "sprd". */
export const SPARK_SALT = 0x7370726b;
const SPARK_PICK_SALT = 0x73706b70;
const SPARK_FIRE_SALT = 0x73706b66;
export const BURST_SALT = 0x62727374;
const SPREAD_SALT = 0x73707264;

/** A draw in [0, 1) of the city of `seed` for `salt`, month `month` and tile `tile`. */
export function incidentDraw(seed: number, salt: number, month: number, tile: TileIndex): number {
  return nextFloat(seedRng(hash32(seed, salt, month, tile)));
}

/** Chance a month that one power line tile sparks at power funding `f` (AP-34); 0 from `spark.below` (50 %) up. */
export function sparkChance(f: number): number {
  return f < I.spark.below ? (I.spark.perTile * (I.spark.below - f)) / I.spark.below : 0;
}

/** Chance a month that one whole pipe tile bursts by itself at water funding `f` (AP-35); 0 from `burst.below` up. */
export function burstChance(f: number): number {
  return f < I.burst.below ? (I.burst.perTile * (I.burst.below - f)) / I.burst.below : 0;
}

/** One spark of a month: its tile, the building it lit (if any) and what became of the fire. */
export interface SparkReport {
  tile: TileIndex;
  /** The building it set on fire; `null`: nothing to light within reach, or no more spark fires this month. */
  buildingId: number | null;
  outcome: 'none' | 'extinguished' | 'damaged';
}

/** What the network incidents of one close did. */
export interface NetworkIncidents {
  sparks: SparkReport[];
  /** Fires the sparks lit (also local fires: step 7 recomputes after a damaging one). */
  fires: LocalFireReport[];
  /** Pipe tiles that burst at this close, in tile order. */
  bursts: TileIndex[];
  /** Buildings the sinkholes wrecked, in id order. */
  wrecked: number[];
  /** Broken pipe tiles repaired at this close. */
  repaired: number;
}

/** Active R/C/I with a footprint tile within `reach` (Chebyshev) of tile `i`, in id order. */
function zoneBuildingsNear(state: GameState, i: TileIndex, reach: number): Building[] {
  const { width, height, building } = state.world;
  const x = i % width;
  const y = Math.floor(i / width);
  const ids = new Set<number>();
  for (let yy = Math.max(0, y - reach); yy <= Math.min(height - 1, y + reach); yy++) {
    for (let xx = Math.max(0, x - reach); xx <= Math.min(width - 1, x + reach); xx++) {
      const id = building[yy * width + xx] ?? 0;
      if (id !== 0) ids.add(id);
    }
  }
  const out: Building[] = [];
  for (const id of [...ids].sort((a, b) => a - b)) {
    const b = state.buildingIndex.get(id);
    if (b) out.push(b);
  }
  return out;
}

/**
 * The sparks of the month close ending on `state.tick` (see the header): draws every line tile, then lets the first
 * sparks with an R/C/I in reach set fires, up to `firesPerMonth`. `onFire`: buildings already burning this month (the
 * month's local fires) — a spark does not light them again.
 */
export function monthlySparks(
  state: GameState,
  ctx: ApplyContext,
  onFire: ReadonlySet<number> = new Set(),
  field: CoverageField | null = null,
): { sparks: SparkReport[]; fires: LocalFireReport[] } {
  const chance = sparkChance(state.economy.funding.power);
  const sparks: SparkReport[] = [];
  const fires: LocalFireReport[] = [];
  if (chance <= 0) return { sparks, fires };
  const { world } = state;
  const { seed } = state.meta;
  const month = monthIndexOf(state.tick);
  for (let i = 0; i < world.powerLine.length; i++) {
    if (world.powerLine[i] !== PowerLineCode.Line) continue;
    if (incidentDraw(seed, SPARK_SALT, month, i) < chance) {
      sparks.push({ tile: i, buildingId: null, outcome: 'none' });
      ctx.events.push({ kind: 'lineSparked', tile: i });
    }
  }
  if (!state.options.localFires) return { sparks, fires };
  let fireField = field;
  const lit = new Set(onFire);
  for (const spark of sparks) {
    if (fires.length >= I.spark.firesPerMonth) break;
    const near = zoneBuildingsNear(state, spark.tile, I.spark.reach).filter((b) => b.state === 'active' && isZoneKey(b.kind) && !lit.has(b.id));
    if (near.length === 0) continue;
    const b = near[Math.min(near.length - 1, Math.floor(incidentDraw(seed, SPARK_PICK_SALT, month, spark.tile) * near.length))]!;
    fireField ??= coverageField(state, 'fire');
    const strength = footprintStrength(fireField, b);
    const extinguish = extinguishChance(strength);
    const damaged = !(incidentDraw(seed, SPARK_FIRE_SALT, month, spark.tile) < extinguish);
    lit.add(b.id);
    if (damaged) burnBuilding(state, ctx, b as ZoneBuilding);
    spark.buildingId = b.id;
    spark.outcome = damaged ? 'damaged' : 'extinguished';
    const fire: LocalFireReport = {
      buildingId: b.id,
      tile: b.y * world.width + b.x,
      outcome: damaged ? 'damaged' : 'extinguished',
      cause: 'spark',
      chance,
      flammability: 0,
      strength,
      extinguishChance: extinguish,
    };
    fires.push(fire);
    ctx.events.push({ kind: 'localFire', fire: { ...fire } });
  }
  return { sparks, fires };
}

/** A building in a sinkhole: R/C/I abandoned with cause `sinkhole`, any other kind a ruin with it (AP-30). */
function wreck(state: GameState, ctx: ApplyContext, b: Building): void {
  if (isZoneKey(b.kind)) {
    sinkBuilding(state, ctx, b as ZoneBuilding);
    return;
  }
  b.state = 'abandoned';
  b.abandonCause = 'sinkhole';
  for (const i of footprintTiles(state.world, b)) markTileDirty(ctx.changes.dirty, state.world, 'buildings', i);
  ctx.changes.buildingsChanged.push(b.id);
}

/**
 * The pipes at the close ending on `state.tick`: repair above `repairAbove`, else bursts below `burst.below` — each
 * whole tile by its own chance or, beside a tile broken before this close, by `spread` — and their sinkholes.
 */
export function monthlyPipes(state: GameState, ctx: ApplyContext): { bursts: TileIndex[]; wrecked: number[]; repaired: number } {
  const { world } = state;
  const f = state.economy.funding.water;
  const { dirty } = ctx.changes;
  if (f > I.repairAbove) {
    let repaired = 0;
    for (let i = 0; i < world.pipe.length; i++) {
      if (world.pipe[i] !== PipeCode.Broken) continue;
      world.pipe[i] = PipeCode.Pipe;
      markTileDirty(dirty, world, 'networks', i);
      markTileDirty(dirty, world, 'overlays', i);
      repaired += 1;
    }
    return { bursts: [], wrecked: [], repaired };
  }
  const chance = burstChance(f);
  if (chance <= 0) return { bursts: [], wrecked: [], repaired: 0 };
  const { width, height } = world;
  const { seed } = state.meta;
  const month = monthIndexOf(state.tick);
  const brokenBefore = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < width && y < height && world.pipe[y * width + x] === PipeCode.Broken;
  const bursts: TileIndex[] = [];
  for (let i = 0; i < world.pipe.length; i++) {
    if (world.pipe[i] !== PipeCode.Pipe) continue;
    const x = i % width;
    const y = Math.floor(i / width);
    const nextToBroken = brokenBefore(x - 1, y) || brokenBefore(x + 1, y) || brokenBefore(x, y - 1) || brokenBefore(x, y + 1);
    const bursts1 = incidentDraw(seed, BURST_SALT, month, i) < chance;
    const spreads = nextToBroken && incidentDraw(seed, SPREAD_SALT, month, i) < I.burst.spread;
    if (bursts1 || spreads) bursts.push(i);
  }
  const wrecked = new Set<number>();
  for (const i of bursts) {
    ctx.events.push({ kind: 'pipeBurst', tile: i });
    world.pipe[i] = PipeCode.Broken;
    markTileDirty(dirty, world, 'networks', i);
    markTileDirty(dirty, world, 'overlays', i);
  }
  for (const i of bursts) {
    for (const b of zoneBuildingsNear(state, i, I.burst.reach)) {
      if (b.state === 'abandoned' || wrecked.has(b.id)) continue;
      wreck(state, ctx, b);
      wrecked.add(b.id);
    }
  }
  return { bursts, wrecked: [...wrecked].sort((a, b) => a - b), repaired: 0 };
}

/**
 * Step 6 of the month close, after the local fires (`incidentsSystem`): sparks, then the pipes; the networks are
 * recomputed when a pipe or a building changed; each kind of incident is reported once (`power_line_spark`,
 * `pipe_burst`, `pipes_repaired`).
 */
export function networkIncidents(state: GameState, ctx: ApplyContext, onFire: ReadonlySet<number> = new Set()): NetworkIncidents {
  const { sparks, fires } = monthlySparks(state, ctx, onFire);
  const { bursts, wrecked, repaired } = monthlyPipes(state, ctx);
  // Pipes changed; the power grids did not — a sinkhole only abandons buildings or leaves ruins, which still conduct.
  if (bursts.length > 0 || repaired > 0) recomputeUtilities(state, ctx.changes.dirty, { grids: true, networks: false });
  if (sparks.length > 0) {
    const fire = sparks.find((s) => s.outcome !== 'none');
    emitNotification(
      state,
      ctx,
      'power_line_spark',
      { sparks: sparks.length, outcome: fire?.outcome ?? 'none', funding: state.economy.funding.power },
      { tile: fire ? fires[0]!.tile : sparks[0]!.tile },
    );
  }
  if (bursts.length > 0) {
    emitNotification(state, ctx, 'pipe_burst', { tiles: bursts.length, wrecked: wrecked.length, funding: state.economy.funding.water }, { tile: bursts[0]! });
  }
  if (repaired > 0) emitNotification(state, ctx, 'pipes_repaired', { tiles: repaired });
  return { sparks, fires, bursts, wrecked, repaired };
}
