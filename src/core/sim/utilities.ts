// Power and water (GAME_DESIGN §7, D-06, D-34; proto-3 GAME_DESIGN §14, P3-10; proto-4 GAME_DESIGN §2–§3, P4-01, P4-02),
// in SC4 units: power in MWh and water in m³ a month. Producers are the four power plants and the water tower and pump,
// each giving its catalog `output` × the `output` funding curve (AP-17, AP-37), and the waste-to-energy plant, which
// gives the power its last month's burning earned (`Building.output` MWh, P3-09, AP-16). Consumers draw
// `consumptionOf`: R/C/I by zone and stage (AP-08), civic buildings their catalog SC4 use, × the `power` and `water`
// ordinances (resources.ts).
// - Power goes through the power grids (power-grid.ts, P4-01): lines, buildings and R/C/I zones conduct, roads do
//   not. Each grid shares its own plants' output; short of demand, a rolling blackout of its consumers (BALANCE §14
//   P, AP-24); without a working plant nobody in it gets power.
// - Water goes only through the pipes (water-grid.ts, P4-02): a network waters 6 tiles around its pipes and water
//   buildings; a pump or tower pumps with power from its grid; short of demand, the radius shrinks (AP-27).
// Recomputed in full once a month and right after commands that change roads, conductors (zones, lines,
// buildings), pipes, a plant's or a department's funding or the power and water ordinances.

import type { ApplyContext } from '../rules/registry.ts';
import type { GameState } from '../state.ts';
import type { TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { markTileDirty, type DirtySet } from '../world/chunks.ts';
import type { World } from '../world/world.ts';
import { emitNotification } from './notifications.ts';
import { commitGrids, distributePower, gridLabels, joinedGrid, reserveGridCapacity, sourceGrids, unpoweredGrids, type PowerGridFlow } from './power-grid.ts';
import { commitWater, distributeWater, reserveWater, waterFieldOf, waterNetworkOf, waterSpare, type WaterNetworkFlow } from './water-grid.ts';
import type { Resource, ResourceFlow } from './resources.ts';
import type { SimSystem } from './tick.ts';
import { waterPollutionField } from './water-pollution.ts';

export {
  blackoutMonth,
  blackoutPhase,
  consumptionFactor,
  consumptionOf,
  producedBy,
  producerSupply,
  type Blackout,
  type Resource,
  type ResourceFlow,
} from './resources.ts';

export interface UtilityReport {
  /** The city: sums over the power grids. */
  power: ResourceFlow;
  water: ResourceFlow;
  /** Each power grid (P4-01), by number − 1. */
  grids: PowerGridFlow[];
  /** Each water network (P4-02), by number − 1. */
  networks: WaterNetworkFlow[];
}

type Footprint = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/**
 * Free capacity of `resource` for a building at `at`, as of the last recompute plus this month's reservations (T08):
 * power — its grid's (an empty lot is a conductor, so it has a grid), water — its network's (the nearest that waters it).
 */
export function spareCapacity(state: GameState, resource: Resource, at: Pick<Building, 'x' | 'y'> & Partial<Pick<Building, 'w' | 'h'>>): number {
  if (resource === 'power') {
    const { supply, demand } = joinedGrid(state, sourceGrids(state, { w: 1, h: 1, ...at }));
    return supply > 0 ? Math.max(0, supply - demand) : 0;
  }
  return waterSpare(state, waterNetworkOf(state, { w: 1, h: 1, ...at }));
}

/**
 * Books `amount` more consumption of `resource` by a building at `at` until the next recompute, e.g. an upgrade in
 * the middle of a month (T08), so several upgrades in one month cannot take the same spare capacity twice. Power is
 * booked in the building's grid.
 */
export function reserveCapacity(state: GameState, resource: Resource, amount: number, at: Pick<Building, 'x' | 'y'> & Partial<Pick<Building, 'w' | 'h'>>): void {
  if (resource === 'power') reserveGridCapacity(state, sourceGrids(state, { w: 1, h: 1, ...at })[0] ?? 0, amount);
  else reserveWater(state, waterNetworkOf(state, { w: 1, h: 1, ...at }), amount);
}

/**
 * Whether a building gets `resource` as of the last recompute: its anchor tile in the layer. A
 * consumer's footprint shows whether it is served (D-34), so an active service facility without power
 * or water reads 0 here (P2-04); a building that draws nothing reads whether its network has some to spare.
 */
export function hasResource(world: World, b: Pick<Building, 'x' | 'y'>, resource: Resource): boolean {
  return world[resource][b.y * world.width + b.x] === 1;
}

function commitLayer(world: World, layer: Uint8Array, next: Uint8Array, dirty: DirtySet | undefined): void {
  for (let i = 0; i < layer.length; i++) {
    if (layer[i] === next[i]) continue;
    layer[i] = next[i] ?? 0;
    if (dirty) markTileDirty(dirty, world, 'overlays', i);
  }
}

/**
 * What of the networks' geometry a recompute may keep from the last one: `grids` — the power grid labels (no conductor
 * changed: zones, power lines, building footprints); `networks` — the water networks and their reach (no pipe or water
 * building changed). Kept geometry is read from the caches of the last commit (`gridLabels`, `waterFieldOf`).
 */
export interface KeepGeometry {
  grids: boolean;
  networks: boolean;
}

/**
 * Recomputes the `power` and `water` layers, `stats.power*`/`water*` and `stats.powerGrids` from scratch. Tiles
 * whose value changed are marked on the `overlays` channel of `dirty`. `keep`: what geometry the change left as it was
 * (P4-09: labelling the grids and the water reach are most of a recompute — ~1 and ~0.8 ms on 128×128); by default
 * everything is derived again. The month close's second recompute after a fire keeps both (fires only abandon R/C/I
 * buildings, which still conduct); a command keeps what its edit did not touch (`after-edit.ts`).
 */
export function recomputeUtilities(state: GameState, dirty?: DirtySet, keep: KeepGeometry = { grids: false, networks: false }): UtilityReport {
  const { world } = state;
  const power = keep.grids ? distributePower(state, gridLabels(state)) : distributePower(state);
  // The power layer first: the treatment plant cleans the water only with power (P4-04), and the water pollution it
  // leaves stops the pumps under too dirty water.
  commitLayer(world, world.power, power.layer, dirty);
  // A water building is a power consumer of its grid: it pumps while it gets power (P3-D22).
  const water = keep.networks
    ? distributeWater(state, power.served, waterPollutionField(state), waterFieldOf(state))
    : distributeWater(state, power.served, waterPollutionField(state));
  commitLayer(world, world.water, water.layer, dirty);
  commitGrids(state, power);
  commitWater(state, water);
  return { power: power.total, water: water.total, grids: power.grids, networks: water.networks };
}

/**
 * The monthly step (ARCHITECTURE §5, step 2): recompute for the coming month, then the events of a shortage
 * (GAME_DESIGN §11, P3-10, P4-01), each with the first consumer left out as its tile and on the notification
 * cooldown: grids short of power with a working plant — `rolling_blackout` (their supply, demand, the dark buildings
 * and what they would draw, how many grids); grids with consumers and no working plant — `power_shortage` (their
 * demand, consumers and count); networks short of water — `water_shortage` (their supply and demand, how many, the
 * shrunk radius: P4-02).
 */
export function utilitiesMonthly(state: GameState, ctx: ApplyContext): void {
  const report = recomputeUtilities(state, ctx.changes.dirty);
  const round = (n: number): number => Math.round(n);
  const dark = report.grids.filter((g) => g.blackout !== null);
  if (dark.length > 0) {
    const sum = (f: (g: PowerGridFlow) => number): number => dark.reduce((n, g) => n + f(g), 0);
    const first = dark[0]!.firstUnserved;
    emitNotification(
      state,
      ctx,
      'rolling_blackout',
      { supply: round(sum((g) => g.supply)), demand: round(sum((g) => g.demand)), buildings: sum((g) => g.blackout!.dark), cut: round(sum((g) => g.blackout!.cut)), grids: dark.length },
      first === null ? {} : { tile: first },
    );
  }
  const unpowered = unpoweredGrids(report.grids);
  if (unpowered.length > 0) {
    const first = unpowered[0]!.firstUnserved;
    const demand = unpowered.reduce((n, g) => n + g.demand, 0);
    const buildings = unpowered.reduce((n, g) => n + g.consumers, 0);
    emitNotification(state, ctx, 'power_shortage', { demand: round(demand), buildings, grids: unpowered.length }, first === null ? {} : { tile: first });
  }
  // Water short in networks with a working pump: the radius shrinks (AP-27); networks without one water nobody.
  const dry = report.networks.filter((n) => n.demand > n.supply);
  if (dry.length > 0) {
    const sum = (f: (n: WaterNetworkFlow) => number): number => dry.reduce((v, n) => v + f(n), 0);
    const shrunk = dry.filter((n) => n.supply > 0);
    const first = (shrunk[0] ?? dry[0]!).firstUnserved;
    emitNotification(
      state,
      ctx,
      'water_shortage',
      {
        supply: round(sum((n) => n.supply)),
        demand: round(sum((n) => n.demand)),
        networks: dry.length,
        radius: shrunk.length > 0 ? Math.min(...shrunk.map((n) => n.radius)) : 0,
      },
      first === null ? {} : { tile: first },
    );
  }
}

export const utilitiesSystem: SimSystem = { name: 'utilities', monthly: utilitiesMonthly };
