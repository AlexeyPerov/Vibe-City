// What a building or a landfill would have at a spot if it stood there now (P2-09 tool preview,
// ARCHITECTURE proto-2 §3): monthly upkeep at the department's current funding, capacity at that
// funding (police and fire: the strength of their field, P3-05, P3-06; schools and health: places and the
// radius of their buses or ambulances, P3-07), reach, and what it would lack to work. Nothing here is a
// formula of its own: upkeep is
// `upkeepAtFunding` of one building, and for landfill the change of the waste line (`lineUpkeepChange`,
// the line is rounded once a month as the close rounds it, P3-D04),
// capacity `effectiveCapacity`, and the needs are those of `facilityStatus` (road access, power and
// water as the catalog record needs them, funding > 0) and of `landfillIntakes` (road access), and
// new zone lots beyond road reach are those `canSpawn` refuses (`access` layer). Missing needs warn,
// they never block placing or zoning. What a placement would clear or replace on its footprint is the
// rule of `placeBuilding` itself (`placementClearance`, rules/cmd-place.ts, P2-D53). Pure and read-only:
// no state, RNG or layer changes.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import type { FacilityStatus } from '../contracts.ts';
import { placementClearance, type PlacementClearance } from '../rules/cmd-place.ts';
import { HIGHWAY_NET } from '../rules/roads.ts';
import type { FundingLevels, GameState } from '../state.ts';
import { isPlaceableKind, isRciZone, RoadType, type PlaceableKind, type TileIndex, type TileRect } from '../types.ts';
import { footprintTiles, type Building } from '../world/buildings.ts';
import { PipeCode, PowerCode, PowerLineCode, type World } from '../world/world.ts';
import { effectiveCapacity, exactUpkeepAtFunding, kindUpkeepAt, lineUpkeepChange, pipeUpkeepOf, powerLineUpkeepOf, roundMoney, upkeepAtFunding } from './finance.ts';
import { sourceBox } from './coverage-field.ts';
import { edgeSourceBox } from './edge-field.ts';
import { fundingEffect, initialFunding, wholeUnits } from './funding.ts';
import { hasRoadAccess } from './growth-rules.ts';
import { servicePlaces, serviceRadius } from './services.ts';
import { distributePower, gridLabels, gridsNear, joinedGrid, wouldGetPower } from './power-grid.ts';
import { producerSupply } from './resources.ts';
import { waterPollutionField } from './water-pollution.ts';
import type { Resource } from './utilities.ts';
import { distributeWater, footprintWater, waterFieldOf, waterNetworkWorks, wouldGetWater } from './water-grid.ts';

/** Why a building at a spot would not work once finished: the `facilityStatus` reasons it can know now. */
export type PlacementGap = Extract<FacilityStatus, 'no_road' | 'no_power' | 'no_water' | 'unfunded'>;

/** What a kind costs and does at the given funding, wherever it stands. */
export interface PlaceableTerms {
  kind: PlaceableKind;
  /** One-off price (what `placeBuilding` charges). */
  cost: number;
  /** Monthly upkeep it adds: `upkeepAtFunding` at its department's funding (a power plant's own starts there, P4-00). */
  upkeep: number;
  /**
   * Funding percent of its department — power and water too since proto-4 (P4-00); a power plant's own funding it
   * starts with (the power department's level). `null` never since proto-4; kept for callers that print none.
   */
  funding: number | null;
  /**
   * Capacity at that funding (`effectiveCapacity`) once working; stations: their output a month at that funding
   * (MWh or m³, `producerSupply`: the `output` curve, AP-17, P3-10); police and fire:
   * the strength at the centre of its field (P3-05, the `coverage` curve), rounded; schools and health: places
   * at the staff funding a new one starts with (`servicePlaces`, P3-07).
   */
  capacity: number;
  /** Capacity at 100% funding (the catalog's); police and fire: its catalog strength; schools and health: places. */
  nominal: number;
  /**
   * Chebyshev reach of a park from the nearest footprint tile; 0 — the whole road network (or no reach).
   * Police and fire: the radius of its field at that funding; schools and health: the radius at the bus or
   * ambulance funding a new one starts with (`serviceRadius`) — tiles from the centre (Euclidean), one decimal.
   */
  radius: number;
  /** Days of construction before it works (0: at once, the utilities). */
  buildDays: number;
}

/**
 * A placeable kind at the city's funding levels: price, upkeep and capacity as the month close counts
 * them. A new building starts at its department's level (`initialFunding`, P3-02), staff and fleet; a
 * school's or clinic's places follow their funding curve (`servicePlaces`, its radius `serviceRadius`), a
 * waste plant's is linear.
 */
export function placeableTerms(kind: PlaceableKind, funding: Readonly<FundingLevels>): PlaceableTerms {
  const spec = placeableSpec(kind);
  const level = spec.department === null ? null : funding[spec.department];
  // Its staff funding: its own starts at the department's level (`initialFunding`), the rest follow it.
  const start = initialFunding(funding, kind);
  const staff = spec.buildingFunding ? start.funding : (level ?? 100);
  const upkeep = level === null ? spec.upkeep : roundMoney(kindUpkeepAt(kind, staff, start.fleetFunding));
  if (spec.service === 'police' || spec.service === 'fire') {
    // A coverage field, not places (P3-05, P3-06): strength and radius follow the funding curve (a fire
    // station without a road works at 0.8 of both: the preview at the spot says so, `fireGain`).
    const factor = fundingEffect(kind, staff);
    const capacity = Math.round(spec.strength * factor);
    const radius = Math.round(spec.radius * factor * 10) / 10;
    return { kind, cost: spec.cost, upkeep, funding: level, capacity, nominal: spec.strength, radius, buildDays: spec.buildDays };
  }
  if (spec.class === 'utility' && spec.output) {
    // A station (P3-10): its output a month at the funding it starts with — a power plant the level of the power
    // department (its own funding starts there, P4-00), a water building the water department's (AP-37).
    const output = wholeUnits(spec.output.amount, fundingEffect(kind, staff));
    return { kind, cost: spec.cost, upkeep, funding: staff, capacity: output, nominal: spec.output.amount, radius: 0, buildDays: spec.buildDays };
  }
  if (spec.service) {
    // Schools and health (P3-07): places by the staff funding curve, the radius by the bus or ambulance one.
    const radius = Math.round(serviceRadius(kind, start.fleetFunding) * 10) / 10;
    return { kind, cost: spec.cost, upkeep, funding: level, capacity: servicePlaces(kind, staff), nominal: spec.places, radius, buildDays: spec.buildDays };
  }
  return {
    kind,
    cost: spec.cost,
    upkeep,
    funding: level,
    capacity: level === null ? spec.capacity : effectiveCapacity(spec.capacity, staff),
    nominal: spec.capacity,
    radius: spec.radius,
    buildDays: spec.buildDays,
  };
}

/**
 * What a kind placed with its top-left tile at (x, y) would reach, clipped to a `width × height` map; `null`
 * without a radius (utilities and waste plants serve the whole network):
 * - the four services (P3-05–P3-07): the square around the circle of its catalog radius from the centre of
 *   its footprint — the tiles whose centres its field, or its buses and ambulances, may reach;
 * - a park (P3-08): the tiles its larger effect (Res or Com) reaches from its footprint's edge (`edgeSourceBox`).
 */
export function reachRect(kind: PlaceableKind, x: number, y: number, width: number, height: number): TileRect | null {
  const { w, h, service, radius } = placeableSpec(kind);
  if (radius <= 0) return null;
  const box = service ? sourceBox({ cx: x + w / 2, cy: y + h / 2, radius }, width, height) : edgeSourceBox({ x, y, w, h }, radius, width, height);
  return box.x1 >= box.x0 && box.y1 >= box.y0 ? { x: box.x0, y: box.y0, w: box.x1 - box.x0 + 1, h: box.y1 - box.y0 + 1 } : null;
}

type Footprint = Pick<Building, 'x' | 'y' | 'w' | 'h'>;

/**
 * Whether a consumer at `rect` would get `use` of `resource` now: power — the grids it would join (every one within
 * 4 tiles, P4-01) have a working plant and that much spare; water — the network that waters it (6 tiles from its
 * pipes, P4-02) works and has that much spare.
 */
function wouldGet(state: GameState, rect: Footprint, resource: Resource, use: number): boolean {
  return resource === 'power' ? wouldGetPower(state, rect, use) : wouldGetWater(state, rect, use);
}

/**
 * What a building of `kind` with its top-left tile at (x, y) would lack to work if it were finished
 * now, in `facilityStatus` order: no road connected to the highway within reach, no spare power, no
 * spare water (only what the catalog record needs), its department funded at 0%. Every gap is listed,
 * not only the first.
 */
export function placementGaps(state: GameState, kind: PlaceableKind, x: number, y: number): PlacementGap[] {
  const spec = placeableSpec(kind);
  const rect: Footprint = { x, y, w: spec.w, h: spec.h };
  const gaps: PlacementGap[] = [];
  if (spec.needs.road && !hasRoadAccess(state, rect)) gaps.push('no_road');
  if (spec.needs.power && !wouldGet(state, rect, 'power', spec.powerUse)) gaps.push('no_power');
  if (spec.needs.water && !wouldGet(state, rect, 'water', spec.waterUse)) gaps.push('no_water');
  if (spec.department !== null && state.economy.funding[spec.department] <= 0) gaps.push('unfunded');
  return gaps;
}

/** A building of a kind at a spot: its terms, footprint, reach and gaps. */
export interface PlacementOutlook extends PlaceableTerms {
  footprint: TileRect;
  /** `reachRect` of the spot. */
  reach: TileRect | null;
  gaps: PlacementGap[];
  /**
   * What stands there and what placing would clear (`placementClearance`, the rule `placeBuilding`
   * validates with, P2-D53): zoned lots and trees it clears, R/C/I buildings it replaces only with
   * `replace` (their demolition price, residents and jobs), what nothing clears.
   */
  clearance: PlacementClearance;
}

/** What placing `kind` with its top-left tile at (x, y) would give (the footprint must be on the map). */
export function placementOutlook(state: GameState, kind: PlaceableKind, x: number, y: number): PlacementOutlook {
  const { w, h } = placeableSpec(kind);
  const footprint = { x, y, w, h };
  const { width, height } = state.world;
  return {
    ...placeableTerms(kind, state.economy.funding),
    footprint,
    reach: reachRect(kind, x, y, width, height),
    gaps: placementGaps(state, kind, x, y),
    clearance: placementClearance(state, footprintTiles(state.world, footprint)),
  };
}

/** One landfill tile at the city's waste funding (the palette of the waste tools). */
export interface LandfillTerms {
  /** Zoning price per tile. */
  cost: number;
  /** Upkeep of one tile at the funding, whole dollars (the waste line sums tiles exactly and rounds once). */
  upkeep: number;
  funding: number;
  /** Units one tile holds, and takes a month at the funding (with road access). */
  storage: number;
  intake: number;
}

export function landfillTerms(funding: Readonly<FundingLevels>): LandfillTerms {
  const { capacityPerTile, intakePerTile } = BALANCE.sanitation.landfill;
  const { zoneCost, upkeepPerTile } = BALANCE.money.landfill;
  return {
    cost: zoneCost,
    upkeep: upkeepAtFunding(upkeepPerTile, funding.waste),
    funding: funding.waste,
    storage: capacityPerTile,
    intake: Math.min(capacityPerTile, effectiveCapacity(intakePerTile, funding.waste)),
  };
}

/** One power line tile at the power department's level (the palette of the power tools, P4-01). */
export interface LineTerms {
  cost: number;
  /** Exact upkeep of one tile at the level (0.10 at 100 %: the power line sums tiles exactly and rounds once). */
  upkeep: number;
  funding: number;
  /** How far power travels from the line (Chebyshev). */
  reach: number;
}

export function lineTerms(funding: Readonly<FundingLevels>): LineTerms {
  const { cost, upkeep, reach } = BALANCE.networks.powerLine;
  return { cost, upkeep: exactUpkeepAtFunding(upkeep, funding.power), funding: funding.power, reach };
}

/** New landfill tiles (`zoneLandfill`): what they add and hold. */
export interface LandfillOutlook {
  tiles: number;
  /**
   * Monthly upkeep they add to the waste line at the current funding: the exact change of the line, which
   * the close rounds once (`lineUpkeepChange`, P3-D04).
   */
  upkeep: number;
  /** Waste funding percent. */
  funding: number;
  /** Units the new tiles hold together (`capacityPerTile` each). */
  storage: number;
  /** Units they may take a month, as `landfillIntakes` limits an empty tile: those with road access × the month limit. */
  intake: number;
  /** New tiles without road access (`offNetworkTiles`): they take no waste until a road reaches them. */
  offNetwork: TileIndex[];
}

/** What zoning `tiles` (that are not landfill yet) as landfill would add. */
export function landfillOutlook(state: GameState, tiles: readonly TileIndex[]): LandfillOutlook {
  const { capacityPerTile, intakePerTile } = BALANCE.sanitation.landfill;
  const { upkeepPerTile } = BALANCE.money.landfill;
  const funding = state.economy.funding.waste;
  const n = tiles.length;
  const offNetwork = offNetworkTiles(state.world, tiles);
  return {
    tiles: n,
    upkeep: n === 0 ? 0 : lineUpkeepChange(state, 'waste', exactUpkeepAtFunding(n * upkeepPerTile, funding)),
    funding,
    storage: n * capacityPerTile,
    intake: (n - offNetwork.length) * Math.min(capacityPerTile, effectiveCapacity(intakePerTile, funding)),
    offNetwork,
  };
}

/**
 * Of `tiles`, those without road access, in their order: the `access` layer (no road connected to the
 * highway within `BALANCE.roads.accessRadius`, Manhattan), current after every road command.
 */
export function offNetworkTiles(world: World, tiles: readonly TileIndex[]): TileIndex[] {
  const { access } = world;
  const out: TileIndex[] = [];
  for (const i of tiles) if (access[i] !== 1) out.push(i);
  return out;
}

/**
 * How many of `tiles` have a road within the access radius (Manhattan) that is not connected to the
 * highway: `unconnectedRoadNear` (`sim/blockers.ts`, the inspector and the access map) of each tile,
 * in one pass over their bounding box grown by the radius instead of a scan around every tile.
 */
export function countNearUnconnectedRoad(world: World, tiles: readonly TileIndex[]): number {
  if (tiles.length === 0) return 0;
  const { width, height, road, roadNet } = world;
  const r = BALANCE.roads.accessRadius;
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (const i of tiles) {
    const x = i % width;
    const y = (i - x) / width;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  const bw = x1 - x0 + 1;
  const near = new Uint8Array(bw * (y1 - y0 + 1));
  // Every road tile off the highway's network marks its diamond inside the box.
  for (let ry = Math.max(0, y0 - r); ry <= Math.min(height - 1, y1 + r); ry++) {
    for (let rx = Math.max(0, x0 - r); rx <= Math.min(width - 1, x1 + r); rx++) {
      const j = ry * width + rx;
      if (road[j] === RoadType.None || roadNet[j] === HIGHWAY_NET) continue;
      for (let y = Math.max(y0, ry - r); y <= Math.min(y1, ry + r); y++) {
        const span = r - Math.abs(y - ry);
        const row = (y - y0) * bw - x0;
        for (let x = Math.max(x0, rx - span); x <= Math.min(x1, rx + span); x++) near[row + x] = 1;
      }
    }
  }
  let n = 0;
  for (const i of tiles) {
    const x = i % width;
    n += near[((i - x) / width - y0) * bw + x - x0] ?? 0;
  }
  return n;
}

/** New zone lots (`zone`): which of them no road reaches yet. */
export interface ZoneOutlook {
  /** Lots the command would zone. */
  tiles: number;
  /**
   * Of them, lots without road access (`offNetworkTiles`, the rule of `canSpawn`): zoned and paid for
   * like any other, but no building comes until a road connected to the highway is within reach.
   */
  offNetwork: TileIndex[];
  /** Of `offNetwork`, lots with a road in reach that does not reach the highway: connecting it is enough. */
  unconnected: number;
  /**
   * Lots with road access that would have no power once zoned (the rule of `canSpawn`, P4-01): zones conduct, so the
   * new lots join every grid within 4 tiles of them as one grid (a zoned rectangle is one piece: a road through it
   * is jumped); without a working plant and power to spare in those grids no building comes until a power line or a
   * plant connects them. Not amber: a line or a plant usually follows.
   */
  unpowered: number;
}

/** What zoning `tiles` (the lots a `zone` command would change) would leave without a road or power. */
export function zoneOutlook(state: GameState, tiles: readonly TileIndex[]): ZoneOutlook {
  const { world } = state;
  const offNetwork = offNetworkTiles(world, tiles);
  const off = new Set(offNetwork);
  let unpowered = 0;
  if (tiles.length > 0) {
    let x0 = world.width;
    let y0 = world.height;
    let x1 = -1;
    let y1 = -1;
    for (const i of tiles) {
      const x = i % world.width;
      const y = (i - x) / world.width;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
    const { supply, demand } = joinedGrid(state, gridsNear(state, { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }));
    if (!(supply > 0 && supply > demand)) for (const i of tiles) if (!off.has(i)) unpowered += 1;
  }
  return { tiles: tiles.length, offNetwork, unconnected: countNearUnconnectedRoad(world, offNetwork), unpowered };
}

/** A power line the `buildPowerLine` command would lay (P4-01): what the tooltip says beside the price. */
export interface LineOutlook {
  /** Line tiles it lays (the command's `affected`) and path tiles it skips for free (roads, zones, buildings, lines). */
  tiles: number;
  skipped: number;
  /** The change of this month's power line of the budget (0.10 a tile × the power level, rounded once: P3-D04). */
  upkeep: number;
  /** The power department's level the upkeep is at. */
  funding: number;
  /** The grids the line joins into one (every grid within 4 tiles of a new line tile), how many have a working plant. */
  grids: number;
  powered: number;
  /** Supply and demand of the joined grid (MWh a month): with a plant and demand to meet, the line feeds it. */
  supply: number;
  demand: number;
  /** Demand of the joined grids that have no working plant now: what the line brings power to. */
  newlyPowered: number;
  /** Joined grids without a working plant (zones, buildings): what the line connects to a plant, if one is there. */
  unpowered: number;
  /**
   * What the line would light (P4-07: the networks run again with it, `distributePower`): zoned lots (R/C/I tiles, built
   * on or not) and buildings that get power with it and have none now.
   */
  lots: number;
  buildings: number;
  /** The working plant with the most output among the joined grids (what the line connects to), if any. */
  plant: PlaceableKind | null;
}

/** What laying a line on `tiles` (the command's `affected`) out of a path of `pathTiles` tiles would do. */
export function lineOutlook(state: GameState, tiles: readonly TileIndex[], pathTiles: number): LineOutlook {
  const { width } = state.world;
  const found = new Set<number>();
  for (const i of tiles) {
    const x = i % width;
    for (const g of gridsNear(state, { x, y: (i - x) / width, w: 1, h: 1 })) found.add(g);
  }
  const grids = [...found].sort((a, b) => a - b);
  const joined = joinedGrid(state, grids);
  let powered = 0;
  let unpoweredDemand = 0;
  for (const g of grids) {
    const s = state.stats.powerGrids[g - 1];
    if (!s) continue;
    if (s.supply > 0) powered += 1;
    else unpoweredDemand += s.demand;
  }
  const funding = state.economy.funding.power;
  return {
    tiles: tiles.length,
    skipped: Math.max(0, pathTiles - tiles.length),
    upkeep: lineUpkeepChange(state, 'power', powerLineUpkeepOf(state, tiles.length)),
    funding,
    grids: grids.length,
    powered,
    supply: joined.supply,
    demand: joined.demand,
    newlyPowered: powered > 0 ? unpoweredDemand : 0,
    unpowered: grids.length - powered,
    ...lineWhatIf(state, tiles, grids),
  };
}

/** The networks run again with the line laid (P4-07): lots and buildings it would light, the plant they would hang on. */
function lineWhatIf(state: GameState, tiles: readonly TileIndex[], grids: readonly number[]): { lots: number; buildings: number; plant: PlaceableKind | null } {
  const { world } = state;
  let plant: PlaceableKind | null = null;
  let best = 0;
  const label = gridLabels(state).label;
  for (const b of state.buildings) {
    if (b.state !== 'active' || !grids.includes(label[b.y * world.width + b.x] ?? 0)) continue;
    const supply = producerSupply(state, b, 'power');
    if (supply > best && isPlaceableKind(b.kind)) {
      best = supply;
      plant = b.kind;
    }
  }
  if (tiles.length === 0 || plant === null) return { lots: 0, buildings: 0, plant };
  const powerLine = Uint8Array.from(world.powerLine);
  for (const i of tiles) powerLine[i] = PowerLineCode.Line;
  const view = { ...state, world: { ...world, powerLine } } as GameState;
  const after = distributePower(view).layer;
  let lots = 0;
  for (let i = 0; i < after.length; i++) {
    if (after[i] !== PowerCode.On || world.power[i] === PowerCode.On || !isRciZone(world.zone[i] ?? 0)) continue;
    lots += 1;
  }
  let buildings = 0;
  for (const b of state.buildings) {
    const i = b.y * world.width + b.x;
    if (b.state === 'active' && after[i] === PowerCode.On && world.power[i] !== PowerCode.On) buildings += 1;
  }
  return { lots, buildings, plant };
}

/** Pipes the `buildPipe` command would lay (P4-02): what the tooltip says beside the price. */
export interface PipeOutlook {
  /** Pipe tiles it lays (new or relaid over a broken one) and whole pipe tiles on the path it skips. */
  tiles: number;
  skipped: number;
  /** Broken tiles it lays again (a burst, P4-05). */
  relaid: number;
  /** The change of this month's water line of the budget (0.10 a tile × the water level, rounded once). */
  upkeep: number;
  funding: number;
  /** The water networks the pipes join into one, and how many of them have a working pump or tower. */
  networks: number;
  working: number;
  /**
   * The networks run again with the pipes (P4-07, `distributeWater`): buildings that would get water and have none now,
   * and buildings of the joined network left dry — its pumps short of the use (a shrunk radius).
   */
  watered: number;
  dry: number;
}

/** What laying pipes on `tiles` (the command's `affected`) out of a path of `pathTiles` tiles would do. */
export function pipeOutlook(state: GameState, tiles: readonly TileIndex[], pathTiles: number): PipeOutlook {
  const { world } = state;
  const field = waterFieldOf(state);
  const found = new Set<number>();
  for (const i of tiles) {
    // A new pipe joins the networks of the whole pipes and water buildings beside it by side.
    const x = i % world.width;
    for (const j of [i - world.width, i + world.width, x > 0 ? i - 1 : -1, x < world.width - 1 ? i + 1 : -1]) {
      if (j < 0 || j >= world.pipe.length || field.dist[j] !== 0) continue;
      found.add(field.network[j]!);
    }
  }
  let working = 0;
  for (const n of found) if (waterNetworkWorks(state, n)) working += 1;
  const funding = state.economy.funding.water;
  return {
    tiles: tiles.length,
    skipped: Math.max(0, pathTiles - tiles.length),
    relaid: tiles.filter((i) => world.pipe[i] === PipeCode.Broken).length,
    upkeep: lineUpkeepChange(state, 'water', pipeUpkeepOf(state, tiles.filter((i) => world.pipe[i] === PipeCode.None).length)),
    funding,
    networks: found.size,
    working,
    ...pipeWhatIf(state, tiles),
  };
}

/** The networks run again with the pipes laid (P4-07): who gets water, who in the joined network stays dry. */
function pipeWhatIf(state: GameState, tiles: readonly TileIndex[]): { watered: number; dry: number } {
  if (tiles.length === 0) return { watered: 0, dry: 0 };
  const { world, buildings } = state;
  const pipe = Uint8Array.from(world.pipe);
  for (const i of tiles) pipe[i] = PipeCode.Pipe;
  const view = { ...state, world: { ...world, pipe }, stats: { ...state.stats, waterGrids: [] } } as GameState;
  // Pumps pump while they get power: as the power layer says now (the pipes change no power).
  const powered = new Int8Array(buildings.length);
  for (let k = 0; k < buildings.length; k++) powered[k] = world.power[buildings[k]!.y * world.width + buildings[k]!.x] === PowerCode.On ? 1 : -1;
  const after = distributeWater(view, powered, waterPollutionField(state));
  const touched = new Set<number>();
  for (const i of tiles) touched.add(after.field.network[i] ?? 0);
  let watered = 0;
  let dry = 0;
  for (let k = 0; k < buildings.length; k++) {
    const served = after.served[k];
    if (served === -1) continue;
    const b = buildings[k]!;
    const had = world.water[b.y * world.width + b.x] === PowerCode.On;
    if (served === 1 && !had) watered += 1;
    const n = footprintWater(view.world, after.field, b).network;
    if (served === 0 && touched.has(n)) dry += 1;
  }
  return { watered, dry };
}
