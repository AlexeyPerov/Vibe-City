// A rule-based city planner on top of the street-grid layout: the "player" behind every autoplayer
// strategy. It zones whole blocks, keeps the zoned area near target R:C:I shares, expands when a
// zone is wanted (demand above a bound) and short of free lots, builds power plants and water buildings
// from a given month and adds more when the network runs low. It only issues ordinary commands.
//
// Proto-2 (P2-12): it zones cheap `medium` blocks until there is water and `high` ones after, raising
// built-up blocks to `high` with `setZoneDensity` when their zone is wanted; it zones landfill 2×2 by 2×2
// (proto-3 P3-09: blocks of at least 2×2) in blocks far from homes and shops (the landfill NIMBY reaches 32 tiles)
// when collection falls short and may add a recycling center and a waste-to-energy plant; it adds plazas to the
// civic blocks. Everything it knows it reads from the state, the allocation and the previews of the game.
//
// Proto-3 (P3-15) taught it the SC4 player's tools: of every kind of a service it builds the one that brings
// the most where it is short per § of upkeep — police and fire by the strength the field still lacks on homes
// (and shops and factories), schools and clinics by the unserved pupils and patients in their radius, capped
// by their places; of the power plants and water buildings the cheapest per MWh or m³ the city will draw; it
// funds schools and clinics only as far as their users need places and power plants only as far as the
// network needs power (building funding), lets parks run at 60 % in deficit months, takes SC4 loans of the
// amount a purchase lacks while the budget carries their payments (and a bridge loan when funds run out),
// and enacts ordinances when crime, health or waste call for them and the budget pays their price.
//
// Proto-4 (P4-01): power goes through lines, buildings and zones, never along roads. Each decision it joins every
// power grid to the main one with the cheapest power line over free land (`lineRoute`: roads are jumped). P4-02: water
// goes only through pipes — once the city has a pump or tower it lays pipes and joins every water network to the main
// one (`pipeRoute`). P4-08 plays the networks as an SC4 mayor: the fuel plants, the waste-to-energy and treatment
// plants in a plant site far from the first district with free land around it (reached only by its line), a pipe
// under every second street, plants funded to need with a lean spare (so they age by SC4's tables), a plant at 10 %
// replaced before it explodes, ruins bulldozed, a treatment plant over dirty water (`NetworkPlan`, DECISIONS P4-D21).
//
// Proto-5 (P5-01, DECISIONS P5-D17): on a map with relief or water (`isRough`) the streets are fitted to the terrain
// (`fitStreets`: no climb over the road grade, bridges over rivers and lakes), a block is claimed only where its
// streets reach the highway and give most of its lots access (`#viable`), zones prefer blocks of good land, and
// buildings and landfill keep off water and footprints too steep to place. On a flat map none of this runs: every
// decision is the one proto-4's planner made (the save fixtures depend on it).
//
// P5-04 (`CapPlan`): the demand caps — a plaza in a civic block when a kind of homes nears its cap (parks lift it), a
// road to the map edge when a kind of offices nears its (a connection to SimNation lifts it).

import { BALANCE } from '../../src/core/config/balance.ts';
import { densityFor, maxStageOf } from '../../src/core/sim/stages.ts';
import { isFarmType, openStage } from '../../src/core/sim/developers.ts';
import { zoneTypes } from '../../src/core/sim/taxes.ts';
import { spawnLot } from '../../src/core/sim/lots.ts';
import { burnsWaste, defaultKindOf, kindsOf, placeableSpec, producesFor, serviceOfKind, utilityKindsOf } from '../../src/core/config/civic.ts';
import type { ServiceAllocation } from '../../src/core/contracts.ts';
import type { Command } from '../../src/core/rules/commands.ts';
import { coverageField, footprintStrength, plannedSource, sourceStrengthAt, type CoverageService } from '../../src/core/sim/coverage-field.ts';
import { capacityOf, totalIncome } from '../../src/core/sim/economy.ts';
import { fireHazard } from '../../src/core/sim/fires.ts';
import { loanPaymentDue, loanRefusal, loansPaymentDue, newLoan, totalDebt } from '../../src/core/sim/finance.ts';
import { isEnacted, ordinanceAvailability, ordinanceCost, ordinanceNumbers } from '../../src/core/sim/ordinances.ts';
import { isParkBuilding, isParkKind } from '../../src/core/sim/parks.ts';
import { demandCaps, type CappedType } from '../../src/core/sim/demand-caps.ts';
import { hasRoadAccess } from '../../src/core/sim/growth-rules.ts';
import { footprintsDistance } from '../../src/core/sim/service-allocation.ts';
import { allocateServices, servicePlaces, serviceCoverage, type CityServices } from '../../src/core/sim/services.ts';
import { cityCrime } from '../../src/core/sim/social.ts';
import { gridLabels, lineRoute } from '../../src/core/sim/power-grid.ts';
import { pipeRoute, waterFieldOf } from '../../src/core/sim/water-grid.ts';
import { producerSupply } from '../../src/core/sim/utilities.ts';
import { footprintWaterPollution, waterPollutionField } from '../../src/core/sim/water-pollution.ts';
import { conditionOf, wearTableOf } from '../../src/core/sim/wear.ts';
import { cityGenerationMilli, wasteCapacities } from '../../src/core/sim/waste.ts';
import type { GameState, PerZone } from '../../src/core/state.ts';
import {
  DensityCode,
  isZoneKey,
  RUIN_CAUSES,
  RoadType,
  SERVICE_KINDS,
  ZONE_KEYS,
  ZoneType,
  type CivicKind,
  type OrdinanceId,
  type ServiceKind,
  type TileCoord,
  type PlaceableKind,
  type UtilityKind,
  type TileRect,
  type ZoneDensity,
  type ZoneKey,
} from '../../src/core/types.ts';
import { HIGHWAY_NET } from '../../src/core/rules/roads.ts';
import { getBuilding, type Building } from '../../src/core/world/buildings.ts';
import { footprintRise, isWaterTile, rectHasWater, slopeOf } from '../../src/core/world/terrain.ts';
import type { Strategy, StrategyContext } from '../autoplayer.ts';
import { blockStreets, createLayout, fitStreets, isRough, neighbours, PITCH, rectTiles, waterStreet, type Block, type Layout } from './layout.ts';

/**
 * What the planner put on a block. `plant`: a block of a plant site (P4-08) — the fuel power plants, the waste-to-energy
 * plant and the water treatment plant, away from homes; `buffer`: a block next to a plant site kept free land, so the
 * site reaches the city only through its power line and that line always has free land to run over (a road or a zone
 * takes a line tile, P4-D05 — landfill too, and landfill conducts nothing: on the buffer it would cut the site off).
 */
type BlockUse = ZoneKey | 'utility' | 'landfill' | 'civic' | 'plant' | 'buffer';

/**
 * A plant site (P4-08, GAME_DESIGN proto-4 §15): 2×2 blocks with the streets between them left unbuilt — 13×13 tiles,
 * room for the plants a city adds as its old ones lose output, their replacements and the 7×6 treatment plant (a block
 * pair, 13×6, where no 2×2 is free) — reserved at the start far from the first district, its neighbours kept as
 * `buffer`. `open` once its streets are built.
 */
interface PlantSite {
  blocks: readonly number[];
  rect: TileRect;
  open: boolean;
}

/** Where a zone prefers its blocks: lower score first (ties: block id). */
export type Placement = 'reasonable' | 'industry-next-to-homes';

export interface UtilityPlan {
  /** First month (0 = Jan of year 1) the planner may build it. */
  fromMonth: number;
  /** Another one is built when spare capacity falls below this share of the supply. */
  spareShare: number;
  /**
   * Kinds it may build (proto-3 P3-15): the cheapest per unit the city draws (`utilityScore`); all of the
   * resource's kinds by default.
   */
  kinds?: readonly UtilityKind[];
}

/**
 * When the planner zones landfill (proto-2 §5, proto-3 §13): from `fromMonth`, whenever the landfills' monthly
 * intake is below `intakeShare` × the month's generation (after recycling) less what the plants burn, or their
 * free room below `roomMonths` months of it, one more 2×2 of a landfill block. Landfill blocks go far from homes
 * and shops (P3-09: the NIMBY of a landfill reaches 32 tiles), next to the landfill there is.
 * From `recyclingFrom` / `wasteToEnergyFrom` residents (null: never) one recycling center / waste-to-energy plant
 * in a utility block, once the budget's operating result can carry its upkeep.
 */
export interface WastePlan {
  fromMonth: number;
  intakeShare: number;
  roomMonths: number;
  recyclingFrom: number | null;
  wasteToEnergyFrom: number | null;
  /** A waste plant that is due may take a loan like an essential purchase (P3-15: the demo city borrows for it). */
  borrow?: boolean;
}

/**
 * When the planner builds police, fire stations, schools and hospitals (proto-2 §3): once the city has
 * `fromPopulation` residents and water, one facility a decision for the service whose demand is
 * covered least, while its coverage is below `buildBelow`, at the civic slot (an existing civic block
 * or a new one) that reaches the most unserved demand — and only where that is at least `minUse` of
 * the facility's capacity, so a far-off corner never gets a station of its own.
 */
export interface ServicePlan {
  fromPopulation: number;
  buildBelow: number;
  minUse: number;
  /** From this many residents a service below `saveBelow` is bought before any new zoning. */
  saveFrom: number;
  saveBelow: number;
  /** Services it never builds (a scenario city: `no-fire`). */
  skip?: readonly ServiceKind[];
}

/**
 * Plazas in the free slots of civic blocks from `fromPopulation` residents, `perCivicBlock` each, when
 * `spare` money is left after one (so a plaza never takes the place of an essential purchase).
 */
export interface ParkPlan {
  fromPopulation: number;
  perCivicBlock: number;
  spare: number;
}

/**
 * Money management (proto-3 P3-15).
 * - `loan`: when an essential purchase (utility, landfill, service) is short of money, an SC4 loan of the amount it
 *   lacks (with the reserve, in steps of 5 000), while the worst operating result of the last three months is at
 *   least `loanCover` × the payments of every loan with the new one; and a bridge loan when the funds fall below
 *   the reserve (whatever the result: what a player does in a deficit).
 * - `trimFunding`: parks at `parksLow` % while the last month ran an operating deficit, back at 100 % after
 *   three months in surplus. Police and fire stay at 100 %: below it they may strike (AP-04).
 * - `buildingFunding`: each school and clinic at the lowest staff funding (from 50 %, step 5) whose places hold its
 *   users with `placesMargin` to spare — lowered only by 10 points or more at a time, raised at once.
 * - `plantFunding`: the power plants at the lowest common funding (from 50 %) that gives the network its demand
 *   with the power plan's spare share.
 */
export interface FinancePlan {
  loan: boolean;
  loanCover: number;
  trimFunding: boolean;
  parksLow: number;
  buildingFunding: boolean;
  placesMargin: number;
  plantFunding: boolean;
}

/**
 * Ordinances (proto-3 P3-15, GAME_DESIGN §6), from `fromPopulation` residents and only while the worst operating
 * result of the last three months is at least `cover` × the price of everything in force with the new one: the
 * crime ones (Youth Curfew, Neighborhood Watch, Junior Sports) when the mean crime of homes is above `crimeAbove`;
 * the health ones (CPR Training, Free Clinics) when the mean health of homes is below `healthBelow`; the waste
 * ones (Paper Reduction, Tire Recycling, Trash Presort) when the landfills fill faster than `landfillMonths` of
 * room; Smoke Detectors while the city has a fire hotspot. The last one enacted is repealed after three months in
 * operating deficit. Gambling never (crime ×1.2).
 */
export interface OrdinancePlan {
  fromPopulation: number;
  cover: number;
  crimeAbove: number;
  healthBelow: number;
  landfillMonths: number;
}

/**
 * Demand caps (proto-5 P5-04): when the used share of a cap reaches `nearShare` — of a kind of homes, a `park` in a free
 * slot of a civic block (beyond `ParkPlan.perCivicBlock`, while the operating result pays twice its upkeep); of a kind
 * of offices, the shortest straight road from the network to the map edge over free land (at most `edgeRoadMax`
 * tiles).
 */
export interface CapPlan {
  nearShare: number;
  park: CivicKind;
  edgeRoadMax: number;
}

export interface PlannerOptions {
  name: string;
  description: string;
  /** Tax rates set on the first day (percent). */
  taxes: PerZone<number>;
  /** Target shares of the zoned area. */
  shares: PerZone<number>;
  /** Density of new blocks once the city has water (stage 3 and 2×2 need it) (proto-2 §1). */
  density: ZoneDensity;
  /** Density of new blocks before that (cheaper; nothing above stage 2 grows without water anyway). */
  earlyDensity: ZoneDensity;
  /** Raise a built-up block of a wanted zone to `density` instead of only zoning new land. */
  upzone: boolean;
  /** Homes from this ring outwards are zoned at this density and never raised (suburbs); null: none. */
  suburbs: { fromRing: number; density: ZoneDensity } | null;
  placement: Placement;
  power: UtilityPlan | null;
  water: UtilityPlan | null;
  waste: WastePlan | null;
  services: ServicePlan | null;
  parks: ParkPlan | null;
  /** Proto-5 (P5-04): parks and roads to the edge against the demand caps; unset or null: none. */
  caps?: CapPlan | null;
  finance: FinancePlan | null;
  ordinances: OrdinancePlan | null;
  /** Streets reach the highway; `false` builds an isolated district (never touching it). */
  connected: boolean;
  /** Innermost ring zoned (2+ keeps an isolated district out of the highway's access radius). */
  minRing: number;
  /** The first district, in order. */
  startBlocks: readonly ZoneKey[];
  /** A zone may expand once its demand is above this... */
  expandDemand: number;
  /** ...and its free lots are fewer than max(minFreeLots, freeShare · its zoned lots). */
  minFreeLots: number;
  freeShare: number;
  /** A zone may run this far above its target share before the most lagging zone is zoned instead. */
  shareTolerance: number;
  maxExpansionsPerDecision: number;
  decideEveryMonths: number;
  /** Funds kept after any purchase. */
  reserve: number;
  /** Zone no new blocks (a frozen city: scenarios). */
  frozen?: boolean;
  /**
   * Proto-4 (P4-08): the networks of an SC4 mayor. `plantSite`: the fuel power plants, the waste-to-energy plant and the
   * water treatment plant go to a plant site away from homes, joined by a power line (false: utility blocks, as in
   * proto-3). `plantSpare`: the spare share the plants' own funding leaves over demand (the power plan's spare share
   * if unset). `replaceAt`: a plant or water building at this condition (%) or below is replaced — a new one beside
   * it, the old one bulldozed once the new one works (null: never; ruins are always bulldozed). `treatment`: a water
   * treatment plant once the residents' mean water pollution under their homes or the worst pump's is above these.
   * `departments`: the power and water departments at `level` % from `fromMonth` (the demo city: below 100 % without
   * an incident — no sparks or bursts at 50 % and up, repairs above 90 %); unset: they stay at 100 %.
   */
  networks?: NetworkPlan;
}

/** See `PlannerOptions.networks`. */
export interface NetworkPlan {
  plantSite: boolean;
  plantSpare?: number;
  replaceAt: number | null;
  treatment: { homesAbove: number; pumpsAbove: number } | null;
  departments?: { level: number; fromMonth: number };
}

export const REASONABLE: PlannerOptions = {
  name: 'reasonable',
  description:
    'street grid from the highway, R:C:I ≈ 50:20:30 (medium, high once there is water), power at once and water in year 2 ' +
    '(the cheapest kind per unit drawn), landfills, services by coverage from 1 000 residents (the kind that brings most per §), ' +
    'school, clinic and plant funding to need, loans when short, ordinances from 5 000, plazas, taxes 9%',
  taxes: { R: 9, C: 9, I: 9 },
  shares: { R: 0.5, C: 0.2, I: 0.3 },
  density: 'high',
  earlyDensity: 'medium',
  upzone: true,
  suburbs: null,
  placement: 'reasonable',
  // Proto-3 (P3-08): nothing is built without power (BALANCE §10), and stage 2 needs water.
  power: { fromMonth: 0, spareShare: 0.2 },
  water: { fromMonth: 12, spareShare: 0.2 },
  // Proto-3 (P3-09): a landfill tile holds 300 and costs 10 a month, so room for a few months ahead, not years.
  waste: { fromMonth: 6, intakeShare: 1.2, roomMonths: 6, recyclingFrom: null, wasteToEnergyFrom: null },
  services: { fromPopulation: 1000, buildBelow: 0.9, minUse: 0.2, saveFrom: 4000, saveBelow: 0.8 },
  parks: { fromPopulation: 3000, perCivicBlock: 1, spare: 4000 },
  // The Medium Plaza: 4 000 of relief for §210 and §25 a month, the most a § of the parks (BALANCE §12, §24).
  caps: { nearShare: 0.8, park: 'plaza', edgeRoadMax: 24 },
  finance: { loan: true, loanCover: 2, trimFunding: true, parksLow: 60, buildingFunding: true, placesMargin: 0.1, plantFunding: true },
  ordinances: { fromPopulation: 5000, cover: 3, crimeAbove: 15, healthBelow: 70, landfillMonths: 12 },
  connected: true,
  minRing: 1,
  startBlocks: ['R', 'R', 'C', 'I'],
  expandDemand: 20,
  minFreeLots: 12,
  freeShare: 0.15,
  shareTolerance: 0.05,
  maxExpansionsPerDecision: 1,
  decideEveryMonths: 1,
  reserve: 500,
  networks: { plantSite: true, plantSpare: 0.05, replaceAt: 10, treatment: { homesAbove: 60, pumpsAbove: 384 } },
};

/** Distance between the centres of two blocks' lots, tiles. */
function blockDistance(a: Block, b: Block): number {
  const dx = a.rect.x + a.rect.w / 2 - (b.rect.x + b.rect.w / 2);
  const dy = a.rect.y + a.rect.h / 2 - (b.rect.y + b.rect.h / 2);
  return Math.sqrt(dx * dx + dy * dy);
}

/** The reach of a landfill's NIMBY (proto-3 P3-09: 32 tiles, BALANCE §13 P) and what it weighs in a block's score. */
const NIMBY_REACH = BALANCE.sanitation.landfill.nimby.radius;
const NIMBY_WEIGHT = 3;

/** How close `block` is to the blocks of `kinds`: Σ (NIMBY reach − distance) over those within it, in tiles. */
function closeness(layout: Layout, block: Block, uses: Map<number, BlockUse>, kinds: readonly BlockUse[]): number {
  let sum = 0;
  for (const [id, use] of uses) {
    if (!kinds.includes(use)) continue;
    sum += Math.max(0, NIMBY_REACH - blockDistance(block, layout.blocks[id]!));
  }
  return sum;
}

/** Chebyshev distance between two rectangles' tiles (1: side by side). */
function rectsDistance(a: TileRect, b: TileRect): number {
  const dx = Math.max(0, a.x - (b.x + b.w - 1), b.x - (a.x + a.w - 1));
  const dy = Math.max(0, a.y - (b.y + b.h - 1), b.y - (a.y + a.h - 1));
  return Math.max(dx, dy);
}

/** How far homes keep from a plant site: the coal plant's air radius (16, BALANCE §17 P). */
const SITE_AIR_REACH = placeableSpec('coal_plant').air?.radius ?? 0;
/** How far pumps keep from a plant site: the widest water pollution of what a site holds (waste-to-energy 19, BALANCE §14 P). */
const SITE_WATER_REACH = Math.max(...(['coal_plant', 'gas_plant', 'oil_plant', 'waste_to_energy'] as const).map((k) => BALANCE.stations.water[k].radius));
/** What a block within that reach of a site adds to the score of homes and civic blocks, of utility blocks (pumps). */
const SITE_AIR_WEIGHT = 100;
const SITE_WATER_WEIGHT = 100;

/** Lower is better. */
function blockScore(layout: Layout, placement: Placement, use: BlockUse, block: Block, uses: Map<number, BlockUse>, sites: readonly TileRect[] = []): number {
  const near = neighbours(layout, block).map((b) => uses.get(b.id));
  const around = neighbours(layout, block, true).map((b) => uses.get(b.id));
  const count = (u: BlockUse): number => near.filter((x) => x === u).length;
  const countAround = (u: BlockUse): number => around.filter((x) => x === u).length;
  const { ring, along } = block;
  // Homes and shops keep away from landfills, landfills from homes and shops (P3-09: NIMBY within 32 tiles).
  const nimby = (kinds: readonly BlockUse[]): number => NIMBY_WEIGHT * closeness(layout, block, uses, kinds);
  // Plant sites (P4-08): homes and civic blocks keep out of the fuel plants' air (coal 16 tiles), pumps out of their
  // water (coal 14, waste-to-energy 19).
  const nearSite = (reach: number): number => sites.filter((r) => rectsDistance(r, block.rect) <= reach).length;
  switch (use) {
    case 'I':
      // Along the highway (logistics), a little away from the centre and from homes.
      return ring * 10 + Math.abs(along - 2) + 4 * countAround('R');
    case 'C':
      // Downtown at the highway entrance and shops among the homes (desirability of R), away from plants.
      return along * 2 + (ring - 1) * 2 - 6 * count('R') + 4 * count('I') + 15 * countAround('utility') + nimby(['landfill']);
    case 'civic':
    case 'R':
      if (placement === 'industry-next-to-homes' && use === 'R') {
        return Math.abs(ring - 2) * 4 + along * 3 - (count('I') > 0 ? 20 : 0);
      }
      // Quiet streets: not next to the highway, away from industry, plants and landfills.
      return (
        Math.abs(ring - 2) * 4 + along * 3 + (ring === 1 ? 8 : 0) + 25 * Math.min(1, count('I')) +
        8 * countAround('I') + 40 * countAround('utility') + nimby(['landfill']) - 2 * count('C') + SITE_AIR_WEIGHT * nearSite(SITE_AIR_REACH)
      );
    case 'utility':
      // Behind the industry, away from homes and shops.
      return ring * 10 + along + 30 * countAround('R') + 15 * countAround('C') + 30 * countAround('civic') - 6 * count('I') + SITE_WATER_WEIGHT * nearSite(SITE_WATER_REACH);
    case 'landfill':
      // Far out, away from homes, shops and civic blocks (the NIMBY), next to the landfill there is.
      return -2 * (ring * 7 + along * 7) + nimby(['R', 'C', 'civic']) - 60 * count('landfill');
    case 'plant':
    case 'buffer':
      return Infinity; // reserved with the site, never picked
  }
}

/**
 * Unserved demand of one service's consumers (the allocation's gaps, road access given). For police and fire
 * (`lack`): the strength the field still lacks on the building to reach the planner's mark.
 */
interface Unserved {
  x: number;
  y: number;
  w: number;
  h: number;
  units: number;
  lack?: number;
}

function unservedOf(state: GameState, a: ServiceAllocation): Unserved[] {
  const out: Unserved[] = [];
  for (const c of a.consumers) {
    if (c.gap === 'none' || c.gap === 'no_road') continue;
    const b = getBuilding(state, c.id);
    if (b) out.push({ x: b.x, y: b.y, w: b.w, h: b.h, units: c.demand - c.served });
  }
  return out;
}

/**
 * Buildings below the planner's mark of a coverage field, with what they still lack: homes without full police
 * (strength below `crime.suppression.full`, P3-05) by their residents; homes, shops and factories out of fire
 * cover (below `fire.covered`, P3-06) by their residents and jobs. What a new station should reach.
 */
function belowField(state: GameState, service: CoverageService): Unserved[] {
  const field = coverageField(state, service);
  const mark = service === 'police' ? BALANCE.crime.suppression.full : BALANCE.fire.covered;
  const out: Unserved[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || (service === 'police' && b.kind !== 'R')) continue;
    const s = footprintStrength(field, b);
    if (s < mark) out.push({ x: b.x, y: b.y, w: b.w, h: b.h, units: capacityOf(b), lack: mark - s });
  }
  return out;
}

/** Unserved units a `w × h` facility at (x, y) with `radius` would reach. */
function reach(unserved: readonly Unserved[], x: number, y: number, w: number, h: number, radius: number): number {
  const spot = { x, y, w, h };
  let units = 0;
  for (const u of unserved) if (footprintsDistance(spot, u) <= radius) units += u.units;
  return units;
}

/** Units of the buildings a new station of `kind` at (x, y) would lift to the mark (their `lack` met on average over the footprint). */
function lifted(state: GameState, unserved: readonly Unserved[], kind: PlaceableKind, x: number, y: number): number {
  const src = plannedSource(state, { kind, x, y, funding: BALANCE.funding.default });
  if (!src) return 0;
  const r = src.radius + 2;
  let units = 0;
  for (const u of unserved) {
    if (u.x + u.w < src.cx - r || u.x > src.cx + r || u.y + u.h < src.cy - r || u.y > src.cy + r) continue;
    let add = 0;
    for (let ty = u.y; ty < u.y + u.h; ty++) for (let tx = u.x; tx < u.x + u.w; tx++) add += sourceStrengthAt(src, tx, ty);
    if (add / (u.w * u.h) >= (u.lack ?? 0)) units += u.units;
  }
  return units;
}

/**
 * What a power plant or water building of `kind` costs a month (upkeep and its price over ten years) per unit of
 * what the city will draw from it: its output, or `need` if that is less. Lower is better.
 */
function utilityScore(kind: UtilityKind, need: number): number {
  const spec = placeableSpec(kind);
  const output = spec.output?.amount ?? 0;
  return (spec.cost / 120 + spec.upkeep) / Math.max(1, Math.min(output, need));
}

export class PlannerStrategy implements Strategy {
  readonly name: string;
  readonly description: string;
  readonly decideEveryMonths: number;
  readonly options: PlannerOptions;
  #layout: Layout | null = null;
  readonly #uses = new Map<number, BlockUse>();
  /** Plant sites (P4-08), in the order reserved. */
  readonly #sites: PlantSite[] = [];
  /** Old plant or water building id → the new one replacing it (bulldozed once the new one works). */
  readonly #replacing = new Map<number, number>();
  readonly #zonedLots: PerZone<number> = { R: 0, C: 0, I: 0 };
  /** The map has relief or water (P5-01): the terrain branches run only then. */
  #rough = false;
  /** `#viable` by block and use this decision (roads change only by the planner's own commands). */
  readonly #viableCache = new Map<string, boolean>();

  constructor(options: PlannerOptions) {
    this.options = options;
    this.name = options.name;
    this.description = options.description;
    this.decideEveryMonths = options.decideEveryMonths;
  }

  /** Block → what the planner put there (for tests and reports). */
  get uses(): ReadonlyMap<number, BlockUse> {
    return this.#uses;
  }

  get layout(): Layout {
    if (!this.#layout) throw new Error('planner: start() first');
    return this.#layout;
  }

  start(ctx: StrategyContext): void {
    this.#layout = createLayout(ctx.state.world);
    this.#rough = isRough(ctx.state);
    for (const z of ZONE_KEYS) {
      if (this.options.taxes[z] !== BALANCE.taxes.default) {
        ctx.dispatch({ type: 'setTaxRate', zone: z, rate: this.options.taxes[z] });
      }
    }
    for (const z of this.options.startBlocks) this.#expand(ctx, z);
    if (this.options.power && this.options.networks?.plantSite) this.#reserveSite(ctx);
  }

  decide(ctx: StrategyContext): void {
    this.#viableCache.clear();
    this.#decide(ctx);
    // A street or zone of this decision may have cut a power line (a road takes its tile): joined again before the
    // month plays, or the city would sit a month without its plant site (P4-08).
    this.#connect(ctx);
  }

  #decide(ctx: StrategyContext): void {
    this.#bridgeLoan(ctx);
    this.#funding(ctx);
    this.#ruins(ctx);
    this.#replace(ctx);
    this.#connect(ctx);
    this.#pipes(ctx);
    this.#treatment(ctx);
    // A city short of power or water saves up for the plant first: nothing else is bought meanwhile.
    if (!this.#utility(ctx, 'power') || !this.#utility(ctx, 'water')) return;
    this.#landfill(ctx);
    // A waste plant that is due is saved up for, like a plant of the network.
    if (!this.#wastePlant(ctx, 'recycling_center') || !this.#wastePlant(ctx, 'waste_to_energy')) return;
    // A service short of its floor coverage in a grown city: save up for the facility, zone nothing.
    if (!this.#service(ctx)) return;
    this.#ordinances(ctx);
    this.#plaza(ctx);
    this.#capRelief(ctx);
    if (this.options.frozen) return;
    this.#upzone(ctx);
    for (let n = 0; n < this.options.maxExpansionsPerDecision; n++) {
      const zone = this.#zoneToExpand(ctx);
      if (!zone || !this.#expand(ctx, zone)) break;
    }
  }

  /**
   * Free (unbuilt) lots of each zone in the planner's blocks that a building may come to: desirable enough
   * (`zoneGrowth.minDesirability`, proto-3 P3-08) — a lot below it waits for the city around it, so it does not
   * count as room to grow — and with room for a lot by a road around it (P5-02: `spawnLot`; a tile deep inside a
   * block waits for a building next to it to grow onto it).
   */
  freeLots(ctx: StrategyContext): PerZone<number> {
    const { world } = ctx.state;
    const out: PerZone<number> = { R: 0, C: 0, I: 0 };
    const min = BALANCE.zoneGrowth.minDesirability;
    for (const [id, use] of this.#uses) {
      if (!isZoneKey(use)) continue;
      const zone = ZoneType[use];
      for (const t of rectTiles(this.layout.blocks[id]!.rect)) {
        const i = t.y * world.width + t.x;
        // On terrain (P5-01) a lot without access or too steep to grow is no room to grow.
        if (this.#rough && (world.access[i] !== 1 || !this.#good(ctx, i, use))) continue;
        if (world.zone[i] === zone && world.building[i] === 0 && (world.desirability[i] ?? 0) >= min && spawnLot(ctx.state, use, i)) out[use] += 1;
      }
    }
    return out;
  }

  #share(zone: ZoneKey, extra = 0): number {
    const total = this.#zonedLots.R + this.#zonedLots.C + this.#zonedLots.I + extra;
    return total === 0 ? 0 : (this.#zonedLots[zone] + extra) / total;
  }

  /** Zones that are wanted (demand above the bound) and short of free lots. */
  #wanted(ctx: StrategyContext): ZoneKey[] {
    const { demand } = ctx.state.economy;
    const free = this.freeLots(ctx);
    const o = this.options;
    return ZONE_KEYS.filter((z) => demand[z] > o.expandDemand && free[z] < Math.max(o.minFreeLots, o.freeShare * this.#zonedLots[z]));
  }

  /**
   * The zone of the next block, or null: some zone is wanted and short of lots. P5-03: the demand of its developer types
   * decides — the wanted zone whose types want the most (the sum of their positive demand) —, the target shares only
   * between zones that want alike (within `shareTolerance` of the bar's range) and to keep a zone from running more than
   * `shareTolerance` above its share while another zone, wanted too, lags.
   */
  #zoneToExpand(ctx: StrategyContext): ZoneKey | null {
    const o = this.options;
    const wanted = this.#wanted(ctx);
    if (wanted.length === 0) return null;
    const { typeDemand } = ctx.state.economy;
    const pull = (z: ZoneKey): number => zoneTypes(z).reduce((a, t) => a + Math.max(0, typeDemand[t]), 0) / BALANCE.typeDemand.scale;
    const lag = (z: ZoneKey): number => this.#share(z) - o.shares[z];
    const ranked = [...wanted].sort((a, b) => (Math.abs(pull(b) - pull(a)) > o.shareTolerance ? pull(b) - pull(a) : lag(a) - lag(b)));
    const best = ranked[0]!;
    if (this.#share(best, 36) - o.shares[best] <= o.shareTolerance) return best;
    return [...wanted].sort((a, b) => lag(a) - lag(b))[0]!;
  }

  #pickBlock(use: BlockUse, ctx: StrategyContext, fits?: (block: Block) => boolean): Block | null {
    const layout = this.layout;
    let best: Block | null = null;
    let bestScore = Infinity;
    const sites = this.#sites.map((s) => s.rect);
    if (this.#rough) return this.#pickOnTerrain(use, ctx, sites, fits);
    for (const block of layout.blocks) {
      if (this.#uses.has(block.id) || block.ring < this.options.minRing) continue;
      const score = blockScore(layout, this.options.placement, use, block, this.#uses, sites);
      if (score < bestScore) {
        best = block;
        bestScore = score;
      }
    }
    return best;
  }

  /**
   * `#pickBlock` on terrain (P5-01): the blocks by score — less good land (`#good`) scores worse — and of them the
   * first one that is `#viable` (and `fits`, if given).
   */
  #pickOnTerrain(use: BlockUse, ctx: StrategyContext, sites: readonly TileRect[], fits?: (block: Block) => boolean): Block | null {
    const scored: { block: Block; score: number }[] = [];
    for (const block of this.layout.blocks) {
      if (this.#uses.has(block.id) || block.ring < this.options.minRing) continue;
      let good = 0;
      for (const t of rectTiles(block.rect)) if (this.#good(ctx, t.y * ctx.state.world.width + t.x, use)) good += 1;
      const share = good / (block.rect.w * block.rect.h);
      const score = blockScore(this.layout, this.options.placement, use, block, this.#uses, sites) + ROUGH_LAND_WEIGHT * (1 - share);
      if (Number.isFinite(score)) scored.push({ block, score });
    }
    scored.sort((a, b) => a.score - b.score || a.block.id - b.block.id);
    for (const { block } of scored) if (this.#viable(ctx, block, use) && (!fits || fits(block))) return block;
    return null;
  }

  /**
   * Whether tile `i` is good land for `use` (P5-01): land for a landfill, else land no steeper than a growing lot may
   * be (`terrain.slope.lot`; a placed building's footprint is checked on its own, `#free`).
   */
  #good(ctx: StrategyContext, i: number, use: BlockUse): boolean {
    if (isWaterTile(ctx.state, i)) return false;
    return use === 'landfill' || slopeOf(ctx.state, i) <= BALANCE.terrain.slope.lot;
  }

  /**
   * Whether a block is worth claiming on terrain (P5-01): with its streets fitted to the terrain (`#streets`), at
   * least `VIABLE_SHARE` of its tiles are good land (`#good`) with road access — a road joined to the highway within
   * the access radius — so the planner never zones lots the streets cannot reach. An isolated district
   * (`connected: false`) asks good land only.
   */
  #viable(ctx: StrategyContext, block: Block, use: BlockUse): boolean {
    const key = `${block.id}:${use === 'landfill' ? 'landfill' : 'lots'}`;
    const cached = this.#viableCache.get(key);
    if (cached !== undefined) return cached;
    const { world } = ctx.state;
    const access = this.options.connected ? accessWith(ctx.state, this.#streets(ctx, block)) : null;
    let good = 0;
    for (const t of rectTiles(block.rect)) {
      const i = t.y * world.width + t.x;
      if (this.#good(ctx, i, use) && (!access || access[i] === 1)) good += 1;
    }
    const ok = good >= Math.max(VIABLE_MIN_LOTS, VIABLE_SHARE * block.rect.w * block.rect.h);
    this.#viableCache.set(key, ok);
    return ok;
  }

  /**
   * Density of new blocks of `use` now: `earlyDensity` until the city has water; then by the stage thresholds (P5-03) —
   * the density of the next stage any of the zone's types is about to open (its open stage + 1), at least `earlyDensity`
   * and at most `density`: high density costs 2.5× medium and holds nothing more until the population opens stage 7.
   */
  #densityNow(ctx: StrategyContext, use: ZoneKey): ZoneDensity {
    const o = this.options;
    if (ctx.state.stats.waterSupply === 0) return o.earlyDensity;
    return thresholdDensity(ctx.state, use, o.earlyDensity, o.density);
  }

  /** Streets and zoning of a block for `use` (`block`, or the best free one), all or nothing on funds. */
  #claimBlock(ctx: StrategyContext, use: BlockUse, zone = true, block: Block | null = this.#pickBlock(use, ctx)): Block | null {
    if (!block) return null;
    const commands: Command[] = this.#streets(ctx, block);
    if (zone && isZoneKey(use)) {
      commands.push({ type: 'zone', rect: block.rect, zone: use, density: this.#isSuburb(block, use) ? this.options.suburbs!.density : this.#densityNow(ctx, use) });
    }
    if (!this.#afford(ctx, commands)) return null;
    for (const cmd of commands) {
      const result = ctx.dispatch(cmd);
      if (cmd.type === 'zone' && (use === 'R' || use === 'C' || use === 'I') && result.ok) this.#zonedLots[use] += result.affected.length;
    }
    this.#viableCache.clear();
    this.#uses.set(block.id, use);
    return block;
  }

  #isSuburb(block: Block, use: BlockUse): boolean {
    const suburbs = this.options.suburbs;
    return use === 'R' && suburbs !== null && block.ring >= suburbs.fromRing;
  }

  #expand(ctx: StrategyContext, zone: ZoneKey): boolean {
    return this.#claimBlock(ctx, zone) !== null;
  }

  /**
   * One block raised (proto-2 §1) once the city has water: of the zones with demand above the upgrade bound, the block
   * whose most lots hold buildings the density stops (at their stage limit), at least `UPZONE_CAPPED` of its lots —
   * raised to the density of the next stage its zone's types open (P5-03, `thresholdDensity`), at most `density`.
   */
  #upzone(ctx: StrategyContext): void {
    const o = this.options;
    if (!o.upzone || o.earlyDensity === o.density || ctx.state.stats.waterSupply === 0) return;
    const { state } = ctx;
    const { world } = state;
    let best: { rect: TileRect; capped: number; density: ZoneDensity } | null = null;
    for (const [id, use] of this.#uses) {
      if (use !== 'R' && use !== 'C' && use !== 'I') continue;
      if (state.economy.demand[use] <= BALANCE.growth.upgradeMinDemand) continue;
      if (this.#isSuburb(this.layout.blocks[id]!, use)) continue;
      const density = thresholdDensity(state, use, o.earlyDensity, o.density);
      const target = DensityCode[density];
      const rect = this.layout.blocks[id]!.rect;
      let zoned = 0;
      let capped = 0;
      let below = false;
      for (const t of rectTiles(rect)) {
        const i = t.y * world.width + t.x;
        if (world.zone[i] !== ZoneType[use]) continue;
        zoned += 1;
        const code = world.density[i] ?? 0;
        if (code >= target) continue;
        below = true;
        const b = getBuilding(state, world.building[i] ?? 0);
        const limit = maxStageOf(use, code === DensityCode.low ? 'low' : 'medium');
        if (b && b.state === 'active' && b.stage >= limit) capped += 1;
      }
      if (!below || zoned === 0 || capped / zoned < UPZONE_CAPPED) continue;
      if (!best || capped / zoned > best.capped) best = { rect, capped: capped / zoned, density };
    }
    if (!best) return;
    const cmd: Command = { type: 'setZoneDensity', rect: best.rect, density: best.density };
    const r = ctx.preview(cmd);
    if (r.ok && this.#canPay(ctx, r.cost)) ctx.dispatch(cmd);
  }


  #canPay(ctx: StrategyContext, cost: number): boolean {
    return ctx.state.economy.funds - cost >= this.options.reserve;
  }

  /**
   * Whether an essential purchase of `cost` can be paid, taking an SC4 loan of what it lacks first when that is
   * the only way and the budget carries the payments (`FinancePlan.loan`).
   */
  #canPayEssential(ctx: StrategyContext, cost: number): boolean {
    if (this.#canPay(ctx, cost)) return true;
    const f = this.options.finance;
    if (!f?.loan) return false;
    const { economy } = ctx.state;
    const amount = loanAmount(cost + this.options.reserve - economy.funds);
    if (amount === null || loanRefusal(economy.loans, amount) !== null) return false;
    // The worst operating result of the last three closed months (interest of the loans in it) must cover the
    // principal of the loans there are and the whole payment of the new one, `loanCover` times.
    const now = loansPaymentDue(economy.loans);
    const due = loanPaymentDue(newLoan(0, amount));
    if (this.#recentNet(ctx) - now.principal < f.loanCover * (due.interest + due.principal)) return false;
    return ctx.dispatch({ type: 'takeLoan', amount }).ok && this.#canPay(ctx, cost);
  }

  /**
   * A bridge loan when the funds have fallen below the reserve (`FinancePlan.loan`): enough for the reserve and six
   * months of the last month's deficit — what a player does to stay solvent — while the debt with it stays within
   * `BRIDGE_DEBT_MONTHS` months of taxes (a city without income gets none: it could never repay).
   */
  #bridgeLoan(ctx: StrategyContext): void {
    const { economy } = ctx.state;
    const last = economy.lastMonth;
    if (!this.options.finance?.loan || !last || economy.funds >= this.options.reserve) return;
    const deficit = Math.max(0, -last.operatingNet);
    const amount = loanAmount(2 * this.options.reserve + 6 * deficit - economy.funds);
    if (amount === null || loanRefusal(economy.loans, amount) !== null) return;
    if (totalDebt(economy.loans) + amount > BRIDGE_DEBT_MONTHS * totalIncome(last)) return;
    ctx.dispatch({ type: 'takeLoan', amount });
  }

  /** Total cost of the commands as they would apply now (streets overlap, so this is an upper bound). */
  #afford(ctx: StrategyContext, commands: readonly Command[]): boolean {
    let cost = 0;
    for (const cmd of commands) {
      const r = ctx.preview(cmd);
      if (r.ok) cost += r.cost;
      // A command the funds cannot pay is refused by its preview, so its cost never adds up (on a flat map kept as
      // proto-4 played it; on terrain, P5-01, the claim waits).
      else if (this.#rough && r.issues.some((issue) => issue.code === 'insufficient_funds')) return false;
    }
    return this.#canPay(ctx, cost);
  }

  /**
   * Power lines (P4-01): every power grid but the main one — a new district, a pump, a plant in its site away from the
   * city (P4-08) — gets the cheapest line (`lineRoute`) to the main grid (the most demand), a few a
   * decision. Zones and buildings carry the power on from there.
   */
  #connect(ctx: StrategyContext): void {
    const { state } = ctx;
    const grids = state.stats.powerGrids;
    if (!grids.some((g) => g.supply > 0)) return;
    let main = 1;
    grids.forEach((g, k) => {
      if (g.demand > (grids[main - 1]?.demand ?? 0)) main = k + 1;
    });
    const { label } = gridLabels(state);
    const seen = new Set<number>([main]);
    let lines = 0;
    for (let i = 0; i < label.length && lines < MAX_LINES_PER_DECISION; i++) {
      const g = label[i]!;
      if (g === 0 || seen.has(g)) continue;
      seen.add(g);
      const route = lineRoute(state, g, (m) => m === main);
      if (!route || route.length === 0) continue;
      const cmd: Command = { type: 'buildPowerLine', path: route };
      const r = ctx.preview(cmd);
      if (!r.ok || !this.#canPayEssential(ctx, r.cost)) continue;
      ctx.dispatch(cmd);
      lines += 1;
    }
  }

  /**
   * Pipes (P4-02), once the city has a pump or tower. P4-08 saves on them as an SC4 player does: a pipe waters 6
   * tiles around, so one pipe under every second parallel street waters the blocks on both sides of it
   * (`waterStreet`), a few blocks a decision; then every other water network is joined to the main one (`pipeRoute`).
   */
  #pipes(ctx: StrategyContext): void {
    const { state } = ctx;
    if (!state.buildings.some((b) => producesFor(b.kind) === 'water')) return;
    const { world } = state;
    let laid = 0;
    for (const [id, use] of this.#uses) {
      if (laid >= MAX_PIPES_PER_DECISION) break;
      if (!isZoneKey(use) && use !== 'civic' && use !== 'utility') continue;
      const path = waterStreet(this.layout, this.layout.blocks[id]!);
      if (!path.some((t) => world.pipe[t.y * world.width + t.x] !== 1)) continue;
      const pipe: Command = { type: 'buildPipe', path };
      const r = ctx.preview(pipe);
      if (!r.ok || !this.#canPayEssential(ctx, r.cost)) return;
      ctx.dispatch(pipe);
      laid += 1;
    }
    // Every network joined to the main one (the most demand: its pipes run under the city, so a route always ends on
    // one — a lone pump or tower has none): a pump feeds the whole city, and a district without one gets its water
    // (AP-27 shrinks the radius only where a network is short).
    const grids = state.stats.waterGrids;
    if (!grids.some((g) => g.supply > 0)) return;
    let main = 1;
    grids.forEach((g, k) => {
      if (g.demand > (grids[main - 1]?.demand ?? 0)) main = k + 1;
    });
    const { network, dist } = waterFieldOf(state);
    const seen = new Set<number>([main]);
    for (let i = 0; i < network.length && laid < MAX_PIPES_PER_DECISION; i++) {
      const n = network[i]!;
      if (dist[i] !== 0 || n === 0 || seen.has(n)) continue;
      seen.add(n);
      // Every network, also one under blocks not built yet: with no water they never grow past stage 1 (P4-08).
      let route = pipeRoute(state, n, (m) => m === main);
      // On terrain (P5-01) the main network may be a lone tower — a route ends on piped land, so none reaches it — then
      // from the main one to this one.
      if (this.#rough && !route) route = pipeRoute(state, main, (m) => m === n);
      if (!route || route.length === 0) continue;
      const cmd: Command = { type: 'buildPipe', path: route };
      const r = ctx.preview(cmd);
      if (!r.ok || !this.#canPayEssential(ctx, r.cost)) continue;
      ctx.dispatch(cmd);
      laid += 1;
    }
  }

  /**
   * A power plant or water building (the toolbar's: coal plant, pump) when the network runs low. Returns
   * false while one is needed and not affordable yet: the planner then saves up (the first ones from
   * their month, more of them always — a shortage stops growth, so they may take the loan).
   */
  #utility(ctx: StrategyContext, resource: 'power' | 'water'): boolean {
    const plan = resource === 'power' ? this.options.power : this.options.water;
    if (!plan || ctx.month < plan.fromMonth) return true;
    const { stats, buildings } = ctx.state;
    const count = buildings.filter((b) => producesFor(b.kind) === resource).length;
    if (resource === 'water' && !buildings.some((b) => producesFor(b.kind) === 'power')) return true;
    if (buildings.some((b) => producesFor(b.kind) === resource && b.state === 'construction')) return true;
    // What the producers give at full funding: the planner lowers plant funding when power is plentiful (`plantFunding`).
    const supply = fullSupply(ctx.state, resource);
    const demand = resource === 'power' ? stats.powerDemand : stats.waterDemand;
    if (count > 0 && supply - demand >= plan.spareShare * supply) return true;
    // The kind that is cheapest per unit the city will draw: what it lacks now, at least what it draws already (it grows).
    const need = Math.max(demand * (1 + plan.spareShare) - supply, demand);
    const kinds = plan.kinds ?? utilityKindsOf(resource);
    const kind = [...kinds].sort((a, b) => utilityScore(a, need) - utilityScore(b, need))[0]!;
    const cost = placeableSpec(kind).cost;
    if (!(count > 0 ? this.#canPayEssential(ctx, cost) : this.#canPay(ctx, cost))) return false;
    const spot = this.#spotFor(ctx, kind);
    if (spot) ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y });
    return true;
  }

  /**
   * Landfill rows when intake or room falls short of the city's waste: one row of a landfill block a
   * decision (a small town pays for a few tiles, not a whole block), a new block once the last is full.
   */
  #landfill(ctx: StrategyContext): void {
    const plan = this.options.waste;
    if (!plan || ctx.month < plan.fromMonth) return;
    // Generation after the ordinances and recycling (P3-09); the plants burn part of it.
    const generation = cityGenerationMilli(ctx.state) / BALANCE.waste.fixedPoint;
    if (generation === 0) return;
    const caps = wasteCapacities(ctx.state);
    const need = Math.max(0, generation - caps.incineration);
    // A landfill tile holds only 300 (P3-09): keep a block's worth of unzoned landfill land claimed ahead, before
    // the zones take every block.
    if (this.#landfillLandLeft(ctx) < LANDFILL_RESERVE_TILES) this.#claimBlock(ctx, 'landfill', false);
    if (caps.intake >= plan.intakeShare * need && caps.landfillFree >= plan.roomMonths * need) return;
    const chunk = this.#landfillChunk(ctx) ?? (this.#claimBlock(ctx, 'landfill', false) ? this.#landfillChunk(ctx) : null);
    if (!chunk) return;
    const cmd: Command = { type: 'zoneLandfill', rect: chunk };
    const r = ctx.preview(cmd);
    if (r.ok && this.#canPayEssential(ctx, r.cost)) ctx.dispatch(cmd);
  }

  /**
   * One recycling center / waste-to-energy plant from its population, in a utility block, once the budget
   * carries its upkeep. Returns false while it is due and not affordable yet (the planner saves up for it).
   */
  #wastePlant(ctx: StrategyContext, kind: 'recycling_center' | 'waste_to_energy'): boolean {
    const plan = this.options.waste;
    const from = kind === 'recycling_center' ? plan?.recyclingFrom : plan?.wasteToEnergyFrom;
    const { state } = ctx;
    if (from == null || state.stats.population < from || state.stats.waterSupply === 0) return true;
    if (state.buildings.some((b) => b.kind === kind)) return true;
    const spec = placeableSpec(kind);
    if (this.#recentNet(ctx) < spec.upkeep) return true;
    if (!(plan?.borrow ? this.#canPayEssential(ctx, spec.cost) : this.#canPay(ctx, spec.cost))) return false;
    const spot = this.#spotFor(ctx, kind);
    if (spot) ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y });
    return true;
  }


  /** Coverage target of the services (the service plan's, else 0.8). */
  get #target(): number {
    return this.options.services?.buildBelow ?? 0.8;
  }

  /**
   * One service facility where coverage is lowest (see `ServicePlan`): of the service's kinds the one whose best
   * spot brings the most per § of upkeep (`#serviceChoice`). Returns false while a service of a city of `saveFrom`
   * residents or more is below `saveBelow` and its facility is not affordable yet: the planner then saves up for it
   * instead of zoning.
   */
  #service(ctx: StrategyContext): boolean {
    const plan = this.options.services;
    const { state } = ctx;
    if (!plan || state.stats.population < plan.fromPopulation || state.stats.waterSupply === 0) return true;
    const services = allocateServices(state);
    const order = SERVICE_KINDS.map((s) => ({ s, coverage: serviceCoverage(state, s, services) }))
      .filter((x) => x.coverage < plan.buildBelow && !plan.skip?.includes(x.s))
      .sort((a, b) => a.coverage - b.coverage);
    const saving = (coverage: number): boolean => state.stats.population >= plan.saveFrom && coverage < plan.saveBelow;
    for (const { s, coverage } of order) {
      // A facility still being built counts as coming coverage: wait for it.
      if (state.buildings.some((b) => serviceOfKind(b.kind) === s && b.state === 'construction')) continue;
      // Below target funding first: raising it costs no construction (`#funding`).
      if (state.economy.funding[s] < BALANCE.funding.default) continue;
      const pick = this.#serviceChoice(ctx, s, services, plan);
      if (!pick) continue;
      const spec = placeableSpec(pick.kind);
      // The budget must carry the upkeep: the worst of the last three operating results covers it.
      if (this.#recentNet(ctx) < spec.upkeep) return true;
      if (!this.#canPayEssential(ctx, spec.cost + (pick.block ? this.#streetsCost(ctx, pick.block) : 0))) return !saving(coverage);
      if (pick.block && !this.#claimBlock(ctx, 'civic', false, pick.block)) return !saving(coverage);
      ctx.dispatch({ type: 'placeBuilding', kind: pick.kind, x: pick.x, y: pick.y });
      return true;
    }
    return true;
  }

  /**
   * The kind and spot of a new facility of `service` (P3-15): for each kind its best spot (`#serviceSpot`) and what
   * it brings there — police and fire: the residents (and jobs) of buildings it lifts to the field's mark
   * (`lifted`); schools and clinics: the unserved pupils or patients within the square inside its radius, at most
   * its places. A kind counts only where it brings at least `minUse` of a default facility's worth (2 500
   * residents of a police or fire station; the places of a primary school or clinic) scaled by its upkeep; the
   * best units per § of upkeep wins.
   */
  #serviceChoice(ctx: StrategyContext, service: ServiceKind, services: CityServices, plan: ServicePlan): (TileCoord & { kind: CivicKind; block: Block | null }) | null {
    const { state } = ctx;
    const field = service === 'police' || service === 'fire';
    const unserved = field ? belowField(state, service) : unservedOf(state, services[service]);
    if (unserved.length === 0) return null;
    const base = placeableSpec(defaultKindOf(service));
    const baseUnits = field ? STATION_RESIDENTS : base.places;
    let best: (TileCoord & { kind: CivicKind; block: Block | null; score: number }) | null = null;
    for (const kind of kindsOf(service)) {
      const spec = placeableSpec(kind);
      const inside = Math.floor(spec.radius * Math.SQRT1_2);
      const units = field
        ? (x: number, y: number) => lifted(state, unserved, kind, x, y)
        : (x: number, y: number) => Math.min(spec.places, reach(unserved, x, y, spec.w, spec.h, inside));
      const spot = this.#serviceSpot(ctx, kind, units, (baseUnits * plan.minUse * spec.upkeep) / base.upkeep, service);
      if (!spot) continue;
      const score = spot.units / spec.upkeep;
      if (!best || score > best.score) best = { x: spot.x, y: spot.y, kind, block: spot.block, score };
    }
    return best;
  }

  /** The worst operating result of the last three closed months (−∞ before three closes). */
  #recentNet(ctx: StrategyContext): number {
    const recent = ctx.state.economy.history.slice(-3);
    return recent.length < 3 ? -Infinity : Math.min(...recent.map((m) => m.operatingNet));
  }

  #streetsCost(ctx: StrategyContext, block: Block): number {
    let cost = 0;
    for (const cmd of this.#rough ? this.#streets(ctx, block) : blockStreets(this.layout, block, this.options.connected)) {
      const r = ctx.preview(cmd);
      if (r.ok) cost += r.cost;
    }
    return cost;
  }

  /**
   * The slot of `kind`'s footprint that brings the most (`units` of a slot): a free slot of a civic block, or the
   * first slot of a free block (claimed as civic) when that brings clearly more. Null when no slot brings `minUnits`.
   */
  #serviceSpot(
    ctx: StrategyContext,
    kind: PlaceableKind,
    units: (x: number, y: number) => number,
    minUnits: number,
    service: ServiceKind,
  ): (TileCoord & { block: Block | null; units: number }) | null {
    const { w, h } = placeableSpec(kind);
    let best: (TileCoord & { block: Block | null; units: number }) | null = null;
    for (const [id, use] of this.#uses) {
      if (use !== 'civic') continue;
      for (const slot of this.#freeSlots(ctx, this.layout.blocks[id]!.rect, w, h)) {
        if (this.#rough && !hasRoadAccess(ctx.state, { ...slot, w, h })) continue;
        const n = units(slot.x, slot.y);
        if (!best || n > best.units) best = { ...slot, block: null, units: n };
      }
    }
    let fresh: (TileCoord & { block: Block | null; units: number }) | null = null;
    for (const block of this.layout.blocks) {
      if (this.#uses.has(block.id) || block.ring < this.options.minRing) continue;
      let slot = this.#freeSlots(ctx, block.rect, w, h)[0];
      if (slot && this.#rough) {
        // On terrain (P5-01): a viable block, and the first slot its streets will reach.
        if (!this.#viable(ctx, block, 'civic')) continue;
        const access = accessWith(ctx.state, this.#streets(ctx, block));
        slot = this.#freeSlots(ctx, block.rect, w, h).find((c) => footprintReached(access, ctx.state.world.width, { ...c, w, h }));
      }
      if (!slot) continue;
      // Civic blocks among homes, away from plants and landfills — but fire stations go where the risk is.
      const around = neighbours(this.layout, block, true).map((b) => this.#uses.get(b.id));
      if (service !== 'fire' && around.some((u) => u === 'utility' || u === 'landfill')) continue;
      const n = units(slot.x, slot.y);
      if (!fresh || n > fresh.units) fresh = { ...slot, block, units: n };
    }
    if (fresh && (!best || fresh.units > NEW_CIVIC_BLOCK_GAIN * best.units)) best = fresh;
    return best && best.units >= minUnits && best.units > 0 ? best : null;
  }

  /** Free `w × h` slots of a block rectangle on a grid of that size, row by row. */
  #freeSlots(ctx: StrategyContext, r: TileRect, w: number, h: number): TileCoord[] {
    const out: TileCoord[] = [];
    for (let y = r.y; y + h <= r.y + r.h; y += h) {
      for (let x = r.x; x + w <= r.x + r.w; x += w) if (this.#free(ctx, x, y, w, h)) out.push({ x, y });
    }
    // On terrain (P5-01) the grid may miss a footprint that fits off it: every offset then, row by row.
    if (this.#rough && out.length === 0) {
      for (let y = r.y; y + h <= r.y + r.h; y++) for (let x = r.x; x + w <= r.x + r.w; x++) if (this.#free(ctx, x, y, w, h)) out.push({ x, y });
    }
    return out;
  }

  /** A plaza in a civic block that has fewer than `perCivicBlock` parks (see `ParkPlan`). */
  #plaza(ctx: StrategyContext): void {
    const plan = this.options.parks;
    const { state } = ctx;
    if (!plan || state.stats.population < plan.fromPopulation) return;
    const last = state.economy.lastMonth;
    const spec = placeableSpec('plaza');
    if (!last || last.operatingNet < 2 * spec.upkeep || !this.#canPay(ctx, spec.cost + plan.spare)) return;
    this.#parkInCivicBlock(ctx, 'plaza', plan.perCivicBlock);
  }

  /** A park of `kind` in the last free slot of the first civic block with fewer than `perBlock` parks; whether placed. */
  #parkInCivicBlock(ctx: StrategyContext, kind: CivicKind, perBlock: number): boolean {
    const { state } = ctx;
    const spec = placeableSpec(kind);
    for (const [id, use] of this.#uses) {
      if (use !== 'civic') continue;
      const r = this.layout.blocks[id]!.rect;
      const parks = state.buildings.filter((b) => isParkKind(b.kind) && b.x >= r.x && b.y >= r.y && b.x < r.x + r.w && b.y < r.y + r.h);
      if (parks.length >= perBlock) continue;
      // The last free slot: services take the first ones.
      const slots = this.#freeSlots(ctx, r, spec.w, spec.h);
      const slot = (this.#rough ? slots.filter((c) => hasRoadAccess(state, { ...c, w: spec.w, h: spec.h })) : slots).at(-1);
      if (!slot) continue;
      return ctx.dispatch({ type: 'placeBuilding', kind, x: slot.x, y: slot.y }).ok;
    }
    return false;
  }

  /**
   * The demand caps (`CapPlan`, P5-04): a park when a kind of homes nears its cap, a road to the map edge when a kind of
   * offices nears its.
   */
  #capRelief(ctx: StrategyContext): void {
    const plan = this.options.caps;
    if (!plan) return;
    const { state } = ctx;
    const caps = demandCaps(state, state.stats);
    const near = (types: readonly CappedType[]): boolean =>
      types.some((t) => {
        const c = caps.types[t];
        return c !== null && c.used >= plan.nearShare * c.cap;
      });
    // A park still being built lifts nothing yet: one at a time.
    const building = state.buildings.some((b) => isParkKind(b.kind) && b.state === 'construction');
    if (!building && near(['R1', 'R2', 'R3'])) {
      const spec = placeableSpec(plan.park);
      const last = state.economy.lastMonth;
      if (last && last.operatingNet >= 2 * spec.upkeep && this.#canPay(ctx, spec.cost)) this.#parkInCivicBlock(ctx, plan.park, Number.MAX_SAFE_INTEGER);
    }
    if (near(['Co2', 'Co3'])) this.#edgeRoad(ctx, plan.edgeRoadMax);
  }

  /**
   * The shortest straight road from a street on the highway's network to the map edge over free land (no building,
   * zone, water or road on the way), at most `max` tiles: a connection to SimNation (P5-04, AP-52).
   */
  #edgeRoad(ctx: StrategyContext, max: number): void {
    const { state } = ctx;
    const { world } = state;
    const { width, height } = world;
    let best: TileCoord[] | null = null;
    for (let i = 0; i < world.road.length; i++) {
      if (world.road[i] !== RoadType.Road || world.roadNet[i] !== HIGHWAY_NET) continue;
      const x0 = i % width;
      const y0 = (i - x0) / width;
      for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
        const steps = dx > 0 ? width - 1 - x0 : dx < 0 ? x0 : dy > 0 ? height - 1 - y0 : y0;
        if (steps === 0 || steps > max || (best && steps + 1 >= best.length)) continue;
        const path: TileCoord[] = [{ x: x0, y: y0 }];
        let clear = true;
        for (let k = 1; k <= steps && clear; k++) {
          const x = x0 + dx * k;
          const y = y0 + dy * k;
          const j = y * width + x;
          clear = world.road[j] === RoadType.None && world.building[j] === 0 && world.zone[j] === ZoneType.None && !isWaterTile(state, j);
          path.push({ x, y });
        }
        if (clear) best = path;
      }
    }
    if (!best) return;
    const cmd: Command = { type: 'buildRoad', path: best };
    const r = ctx.preview(cmd);
    if (r.ok && this.#canPay(ctx, r.cost)) ctx.dispatch(cmd);
  }

  /**
   * Funding (`FinancePlan`): a service department below 100 % whose coverage fell below target goes back up a
   * step at a time; parks at `parksLow` in deficit and back at 100 % in surplus; schools and clinics at the
   * staff funding their users need; power plants at the funding the network needs.
   */
  #funding(ctx: StrategyContext): void {
    const f = this.options.finance;
    const { state } = ctx;
    if (!f) return;
    const { funding, history } = state.economy;
    const { step, default: full } = BALANCE.funding;
    let services: CityServices | null = null;
    for (const s of SERVICE_KINDS) {
      if (funding[s] >= full) continue;
      services ??= allocateServices(state);
      if (serviceCoverage(state, s, services) < this.#target) ctx.dispatch({ type: 'setFunding', department: s, level: Math.min(full, funding[s] + 2 * step) });
    }
    if (f.trimFunding && state.buildings.some(isParkBuilding)) {
      const recent = history.slice(-3);
      const last = state.economy.lastMonth;
      if (last && last.operatingNet < 0 && funding.parks > f.parksLow) ctx.dispatch({ type: 'setFunding', department: 'parks', level: f.parksLow });
      else if (funding.parks < full && recent.length === 3 && recent.every((m) => m.operatingNet > 0)) ctx.dispatch({ type: 'setFunding', department: 'parks', level: full });
    }
    if (f.buildingFunding) this.#facilityFunding(ctx, f.placesMargin);
    const departments = this.options.networks?.departments;
    if (departments && ctx.month >= departments.fromMonth) {
      for (const d of ['power', 'water'] as const) if (funding[d] !== departments.level) ctx.dispatch({ type: 'setFunding', department: d, level: departments.level });
    }
    if (f.plantFunding) this.#plantFunding(ctx);
  }

  /**
   * Each working school and clinic at the lowest staff funding (50–100 %, step 5) whose places hold its users with
   * `margin` to spare: raised at once when short, lowered only by 10 points or more (no monthly flutter).
   */
  #facilityFunding(ctx: StrategyContext, margin: number): void {
    const { state } = ctx;
    const services = allocateServices(state);
    const { step, default: full } = BALANCE.buildingFunding;
    for (const s of ['education', 'health'] as const) {
      for (const f of services[s].facilities) {
        if (f.status !== 'working') continue;
        const b = getBuilding(state, f.id);
        if (!b) continue;
        const kind = b.kind as CivicKind;
        let level: number = full;
        for (let l = FACILITY_FUNDING_FLOOR; l < full; l += step) {
          if (servicePlaces(kind, l) >= f.users * (1 + margin)) {
            level = l;
            break;
          }
        }
        if (level > b.funding || level <= b.funding - 2 * step) ctx.dispatch({ type: 'setBuildingFunding', id: b.id, funding: level });
      }
    }
  }

  /** The city's power demand at the last `plantFunding` (a month ago): how fast it grows. */
  #lastPowerDemand = 0;

  /**
   * The power plants (not the waste-to-energy plant: its funding is what it burns) at the lowest common funding
   * (50–100 %, step 5) that gives the network its demand with the plan's spare share (`plantSpare`), and twice what the
   * demand grew in the last month on top (P4-08: a young town grows ~10 % a month, more than a lean spare covers).
   */
  #plantFunding(ctx: StrategyContext): void {
    const { state } = ctx;
    const spare = this.options.networks?.plantSpare ?? this.options.power?.spareShare ?? 0.2;
    const demand = state.stats.powerDemand;
    const growth = Math.max(0, demand - this.#lastPowerDemand);
    this.#lastPowerDemand = demand;
    let full = 0;
    let fixed = 0;
    const plants = [];
    for (const b of state.buildings) {
      if (b.state !== 'active') continue;
      if (burnsWaste(b.kind)) fixed += b.output;
      else if (producesFor(b.kind) === 'power') {
        plants.push(b);
        // What it gives at full funding now: its age and a missing road count (P4-08), not the catalog's output.
        full += producerSupply(state, { ...b, funding: BALANCE.buildingFunding.default }, 'power');
      }
    }
    if (full === 0) return;
    const { step, default: top } = BALANCE.buildingFunding;
    const share = (demand * (1 + spare) + 2 * growth - fixed) / full;
    const level = Math.min(top, Math.max(FACILITY_FUNDING_FLOOR, Math.ceil((share * 100) / step) * step));
    for (const b of plants) if (b.funding !== level) ctx.dispatch({ type: 'setBuildingFunding', id: b.id, funding: level });
  }

  /** Ordinances the planner enacted, in order (the last is repealed first). */
  readonly #enacted: OrdinanceId[] = [];

  /** One ordinance a decision (see `OrdinancePlan`), or the repeal of the last one after three deficit months. */
  #ordinances(ctx: StrategyContext): void {
    const plan = this.options.ordinances;
    const { state } = ctx;
    if (!plan || state.stats.population < plan.fromPopulation) return;
    const recent = state.economy.history.slice(-3);
    if (recent.length === 3 && recent.every((m) => m.operatingNet < 0)) {
      const id = this.#enacted.pop();
      if (id && isEnacted(state, id)) ctx.dispatch({ type: 'repealOrdinance', id });
      return;
    }
    const wanted: OrdinanceId[] = [];
    const homes = homeMeans(state);
    if (homes.crime > plan.crimeAbove) wanted.push('curfew', 'neighborhood_watch', 'youth_sports');
    if (homes.health < plan.healthBelow) wanted.push('cpr_training', 'free_clinics');
    if (this.#landfillRoom(ctx) < plan.landfillMonths * cityGenerationMilli(state) / BALANCE.waste.fixedPoint) {
      wanted.push('paper_reduction', 'tire_recycling', 'trash_presort');
    }
    if (fireHazard(state).hotspots.length > 0) wanted.push('smoke_detectors');
    const net = this.#recentNet(ctx);
    for (const id of wanted) {
      if (!ordinanceAvailability(state, id).available) continue;
      if (net < plan.cover * ordinanceCost(state, id) || !this.#canPay(ctx, ordinanceNumbers(id).enact)) return;
      if (ctx.dispatch({ type: 'enactOrdinance', id }).ok) this.#enacted.push(id);
      return;
    }
  }

  /** Room left in the landfills and in the unzoned land of the planner's landfill blocks, units. */
  #landfillRoom(ctx: StrategyContext): number {
    return wasteCapacities(ctx.state).landfillFree + this.#landfillLandLeft(ctx) * BALANCE.sanitation.landfill.capacityPerTile;
  }

  /** Tiles of the claimed landfill blocks not zoned landfill yet. */
  #landfillLandLeft(ctx: StrategyContext): number {
    const { world } = ctx.state;
    let left = 0;
    for (const [id, use] of this.#uses) {
      if (use !== 'landfill') continue;
      for (const t of rectTiles(this.layout.blocks[id]!.rect)) {
        const i = t.y * world.width + t.x;
        if (world.zone[i] !== ZoneType.Landfill && !(this.#rough && isWaterTile(ctx.state, i))) left += 1;
      }
    }
    return left;
  }

  /**
   * The first 2×2 of a landfill block that is not all landfill yet (P3-09: blocks of at least 2×2), row pair by row
   * pair; on an odd side the last 2×2 overlaps the one before it.
   */
  #landfillChunk(ctx: StrategyContext): TileRect | null {
    const { world } = ctx.state;
    const n = BALANCE.sanitation.landfill.minBlock;
    for (const [id, use] of this.#uses) {
      if (use !== 'landfill') continue;
      const r = this.layout.blocks[id]!.rect;
      for (let y0 = r.y; y0 < r.y + r.h; y0 += n) {
        const y = Math.min(y0, r.y + r.h - n);
        for (let x0 = r.x; x0 < r.x + r.w; x0 += n) {
          const x = Math.min(x0, r.x + r.w - n);
          // On terrain (P5-01) a 2×2 with water is never all landfill: skipped.
          if (this.#rough && rectHasWater(ctx.state, { x, y, w: n, h: n })) continue;
          for (let dy = 0; dy < n; dy++) {
            for (let dx = 0; dx < n; dx++) if (world.zone[(y + dy) * world.width + x + dx] !== ZoneType.Landfill) return { x, y, w: n, h: n };
          }
        }
      }
    }
    return null;
  }

  #free(ctx: StrategyContext, x: number, y: number, w: number, h: number): boolean {
    const { world } = ctx.state;
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        const i = (y + dy) * world.width + x + dx;
        // A power line holds its tile too (P4-01: a building is not placed on it).
        if (world.road[i] !== RoadType.None || world.building[i] !== 0 || world.zone[i] !== ZoneType.None || world.powerLine[i] !== 0) return false;
      }
    }
    // Terrain (P5-01): no water under the footprint, and no more rise across it than a placed building may take.
    if (this.#rough) {
      const rect = { x, y, w, h };
      if (rectHasWater(ctx.state, rect) || footprintRise(world, rect) > BALANCE.terrain.slope.place) return false;
    }
    return true;
  }

  /** Plants (and waste plants) fill slots of their footprint from the block's first row, single lots (pumps) from its last one. */
  #utilitySpot(ctx: StrategyContext, kind: PlaceableKind): TileCoord | null {
    const { w, h } = placeableSpec(kind);
    for (const [id, use] of this.#uses) {
      if (use !== 'utility') continue;
      const r = this.layout.blocks[id]!.rect;
      // On terrain (P5-01) only a spot the block's streets reach: a street may stop short of a slope.
      const reached = (x: number, y: number): boolean => !this.#rough || hasRoadAccess(ctx.state, { x, y, w, h });
      if (w * h > 1) {
        const slot = this.#freeSlots(ctx, r, w, h).find((c) => reached(c.x, c.y));
        if (slot) return slot;
      } else {
        for (let y = r.y + r.h - 1; y >= r.y; y--) {
          for (let x = r.x + r.w - 1; x >= r.x; x--) if (this.#free(ctx, x, y, 1, 1) && reached(x, y)) return { x, y };
        }
      }
    }
    return null;
  }

  #newUtilitySpot(ctx: StrategyContext, kind: PlaceableKind): TileCoord | null {
    if (this.#rough) {
      // On terrain (P5-01) only a block where the footprint fits somewhere.
      const { w, h } = placeableSpec(kind);
      const block = this.#pickBlock('utility', ctx, (b) => {
        const access = accessWith(ctx.state, this.#streets(ctx, b));
        return this.#freeSlots(ctx, b.rect, w, h).some((c) => footprintReached(access, ctx.state.world.width, { ...c, w, h }));
      });
      return this.#claimBlock(ctx, 'utility', true, block) ? this.#utilitySpot(ctx, kind) : null;
    }
    return this.#claimBlock(ctx, 'utility') ? this.#utilitySpot(ctx, kind) : null;
  }

  /** Where a building of `kind` goes: a plant site for what pollutes (P4-08), else a utility block. */
  #spotFor(ctx: StrategyContext, kind: PlaceableKind): TileCoord | null {
    if (this.options.networks?.plantSite && goesToSite(kind)) {
      const spot = this.#siteSpot(ctx, kind);
      if (spot) return spot;
      // No site left with room: a utility block, as in proto-3 (a large treatment plant fits none — then nowhere).
    }
    return this.#utilitySpot(ctx, kind) ?? this.#newUtilitySpot(ctx, kind);
  }

  /**
   * The streets of a block, without the tiles of a plant site (the street through a site stays unbuilt); on terrain
   * (P5-01) fitted to it (`fitStreets`).
   */
  #streets(ctx: StrategyContext, block: Block): Command[] {
    const commands = blockStreets(this.layout, block, this.options.connected);
    if (this.#sites.length === 0 && !this.#rough) return commands;
    const inSite = (t: TileCoord): boolean => this.#sites.some((s) => rectsDistance(s.rect, { x: t.x, y: t.y, w: 1, h: 1 }) === 0);
    if (this.#rough) return fitted(ctx.state, commands, inSite, this.options.connected);
    const out: Command[] = [];
    for (const cmd of commands) {
      if (cmd.type !== 'buildRoad') continue;
      // A street cut by a site goes on as two pieces.
      let piece: TileCoord[] = [];
      for (const t of cmd.path) {
        if (inSite(t)) {
          if (piece.length > 0) out.push({ type: 'buildRoad', path: piece });
          piece = [];
        } else piece.push(t);
      }
      if (piece.length > 0) out.push({ type: 'buildRoad', path: piece });
    }
    return out;
  }

  /**
   * Reserves a plant site (see `PlantSite`): of the free full blocks in 2×2 (else in pairs side by side along x), the
   * group farthest from the highway's centre (where the city starts), ties by block id; its free neighbours become
   * `buffer`.
   */
  #reserveSite(ctx: StrategyContext): PlantSite | null {
    const { blocks, centre, highway } = this.layout;
    const origin = highway.axis === 'horizontal' ? { x: centre, y: highway.offset } : { x: highway.offset, y: centre };
    const depth = PITCH - 1;
    const free = (b: Block | undefined): b is Block =>
      b !== undefined && !this.#uses.has(b.id) && b.ring >= this.options.minRing && b.rect.w >= depth && b.rect.h >= depth;
    const right = (a: Block): Block | undefined => blocks.find((o) => o.rect.y === a.rect.y && o.rect.h === a.rect.h && o.rect.x === a.rect.x + a.rect.w + 1);
    const below = (a: Block): Block | undefined => blocks.find((o) => o.rect.x === a.rect.x && o.rect.w === a.rect.w && o.rect.y === a.rect.y + a.rect.h + 1);
    let best: PlantSite | null = null;
    let bestScore = -Infinity;
    for (const quads of [true, false]) {
      for (const a of blocks) {
        const b = right(a);
        if (!free(a) || !free(b)) continue;
        const group = [a, b];
        if (quads) {
          const c = below(a);
          const d = c && right(c);
          if (!free(c) || !free(d)) continue;
          group.push(c, d);
        }
        const x1 = Math.max(...group.map((g) => g.rect.x + g.rect.w));
        const y1 = Math.max(...group.map((g) => g.rect.y + g.rect.h));
        const rect = { x: a.rect.x, y: a.rect.y, w: x1 - a.rect.x, h: y1 - a.rect.y };
        if (this.#rough && !this.#siteFits(ctx, rect, group)) continue;
        const cx = rect.x + rect.w / 2;
        const cy = rect.y + rect.h / 2;
        const score = Math.max(Math.abs(cx - origin.x), Math.abs(cy - origin.y)) + Math.abs(cx - origin.x) / 100 + Math.abs(cy - origin.y) / 100;
        if (score > bestScore) {
          bestScore = score;
          best = { blocks: group.map((g) => g.id), rect, open: false };
        }
      }
      if (best) break;
    }
    if (!best) return null;
    this.#sites.push(best);
    for (const id of best.blocks) this.#uses.set(id, 'plant');
    for (const block of blocks) {
      if (this.#uses.has(block.id)) continue;
      if (rectsDistance(block.rect, best.rect) <= 2) this.#uses.set(block.id, 'buffer');
    }
    return best;
  }

  /**
   * Whether a plant site in `rect` holds a fuel plant on terrain (P5-01): a free footprint of land, flat enough to
   * place, with road access once the site's streets — fitted to the terrain — are built.
   */
  #siteFits(ctx: StrategyContext, rect: TileRect, group: readonly Block[]): boolean {
    const inSite = (t: TileCoord): boolean =>
      [rect, ...this.#sites.map((s) => s.rect)].some((r) => rectsDistance(r, { x: t.x, y: t.y, w: 1, h: 1 }) === 0);
    const commands = group.flatMap((b) => blockStreets(this.layout, b, this.options.connected));
    const access = accessWith(ctx.state, fitted(ctx.state, commands, inSite, this.options.connected));
    const { w, h } = placeableSpec('coal_plant');
    const { width } = ctx.state.world;
    for (let y = rect.y; y + h <= rect.y + rect.h; y++) {
      for (let x = rect.x; x + w <= rect.x + rect.w; x++) {
        if (this.#free(ctx, x, y, w, h) && footprintReached(access, width, { x, y, w, h })) return true;
      }
    }
    return false;
  }

  /** Builds the streets of a reserved site (all or nothing on funds). */
  #openSite(ctx: StrategyContext, site: PlantSite): boolean {
    if (site.open) return true;
    const commands = site.blocks.flatMap((id) => this.#streets(ctx, this.layout.blocks[id]!));
    if (!this.#afford(ctx, commands)) return false;
    for (const cmd of commands) ctx.dispatch(cmd);
    this.#viableCache.clear();
    site.open = true;
    return true;
  }

  /**
   * A free spot for `kind` in a plant site — the farthest from the city's start, where the placement validates — opening
   * the site or reserving a new one when the sites are full.
   */
  #siteSpot(ctx: StrategyContext, kind: PlaceableKind): TileCoord | null {
    const { w, h } = placeableSpec(kind);
    for (let pass = 0; pass < 2; pass++) {
      for (const site of this.#sites) {
        if (site.rect.w < w || site.rect.h < h) continue;
        let best: TileCoord | null = null;
        let bestScore = -Infinity;
        const { centre, highway } = this.layout;
        const origin = highway.axis === 'horizontal' ? { x: centre, y: highway.offset } : { x: highway.offset, y: centre };
        for (let y = site.rect.y; y + h <= site.rect.y + site.rect.h; y++) {
          for (let x = site.rect.x; x + w <= site.rect.x + site.rect.w; x++) {
            if (!this.#free(ctx, x, y, w, h) || !hasRoadAccess(ctx.state, { x, y, w, h })) continue;
            const score = Math.abs(x + w / 2 - origin.x) + Math.abs(y + h / 2 - origin.y);
            if (score <= bestScore) continue;
            // The street through the site is not there, so a footprint may stand on its column; it needs road access.
            if (!this.#openSite(ctx, site)) return null;
            if (!ctx.preview({ type: 'placeBuilding', kind, x, y }).ok) continue;
            best = { x, y };
            bestScore = score;
          }
        }
        if (best) return best;
      }
      if (pass === 0 && !this.#reserveSite(ctx)) break;
    }
    return null;
  }

  /** Ruins (a plant that exploded, a building a sinkhole wrecked) are bulldozed: a new one comes where it is short. */
  #ruins(ctx: StrategyContext): void {
    for (const b of ctx.state.buildings) {
      if (b.state !== 'abandoned' || isZoneKey(b.kind) || !b.abandonCause || !RUIN_CAUSES.includes(b.abandonCause)) continue;
      const cmd: Command = { type: 'bulldoze', rect: { x: b.x, y: b.y, w: b.w, h: b.h } };
      const r = ctx.preview(cmd);
      if (r.ok && this.#canPayEssential(ctx, r.cost)) ctx.dispatch(cmd);
    }
  }

  /**
   * A plant or water building at `replaceAt` % condition or below (see `NetworkPlan`): a new one of its kind where its
   * kind goes, then — once the new one works — the old one bulldozed (the network never goes dark for it).
   */
  #replace(ctx: StrategyContext): void {
    const at = this.options.networks?.replaceAt;
    const { state } = ctx;
    for (const [old, next] of this.#replacing) {
      const n = getBuilding(state, next);
      const o = getBuilding(state, old);
      if (!o) {
        this.#replacing.delete(old);
        continue;
      }
      if (!n) {
        this.#replacing.delete(old); // the new one is gone: decided again below
        continue;
      }
      if (n.state !== 'active') continue;
      const cmd: Command = { type: 'bulldoze', rect: { x: o.x, y: o.y, w: o.w, h: o.h } };
      const r = ctx.preview(cmd);
      if (r.ok && this.#canPayEssential(ctx, r.cost)) {
        ctx.dispatch(cmd);
        this.#replacing.delete(old);
      }
    }
    if (at == null) return;
    for (const b of state.buildings) {
      if (b.state !== 'active' || this.#replacing.has(b.id) || wearTableOf(b.kind) === null || conditionOf(b) > at) continue;
      const kind = b.kind as PlaceableKind;
      if (!this.#canPayEssential(ctx, placeableSpec(kind).cost)) return;
      const spot = this.#spotFor(ctx, kind);
      if (!spot) {
        this.#replaceInPlace(ctx, b);
        continue;
      }
      if (!ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y }).ok) continue;
      const id = state.world.building[spot.y * state.world.width + spot.x]!;
      if (id !== 0) this.#replacing.set(b.id, id);
    }
  }

  /**
   * No land for a new one beside it: the old one is bulldozed and a new one built on its spot — once the others can
   * carry the network without it for the construction months, or when it is about to give out anyway (at 3 % or below).
   */
  #replaceInPlace(ctx: StrategyContext, b: Building): void {
    const { state } = ctx;
    const resource = producesFor(b.kind);
    if (!resource) return;
    const demand = resource === 'power' ? state.stats.powerDemand : state.stats.waterDemand;
    const others = fullSupply(state, resource) - producerSupply(state, { ...b, funding: BALANCE.buildingFunding.default }, resource);
    if (others < demand && conditionOf(b) > IN_PLACE_LAST) return;
    const kind = b.kind as PlaceableKind;
    const bulldoze: Command = { type: 'bulldoze', rect: { x: b.x, y: b.y, w: b.w, h: b.h } };
    const r = ctx.preview(bulldoze);
    if (!r.ok || !this.#canPayEssential(ctx, r.cost + placeableSpec(kind).cost)) return;
    ctx.dispatch(bulldoze);
    ctx.dispatch({ type: 'placeBuilding', kind, x: b.x, y: b.y });
  }

  /**
   * A water treatment plant (see `NetworkPlan.treatment`) when the residents' mean water pollution under their homes or
   * the worst pump's or tower's is above the plan's marks, none works yet and the budget's result carries its upkeep.
   */
  #treatment(ctx: StrategyContext): void {
    const plan = this.options.networks?.treatment;
    const { state } = ctx;
    if (!plan || state.buildings.some((b) => b.kind === 'water_treatment' && b.state !== 'abandoned')) return;
    if (!state.buildings.some((b) => producesFor(b.kind) === 'water' && b.state === 'active')) return;
    const field = waterPollutionField(state);
    const { width } = state.world;
    let pumps = 0;
    for (const b of state.buildings) if (producesFor(b.kind) === 'water' && b.state === 'active') pumps = Math.max(pumps, footprintWaterPollution(field, width, b));
    if (homeWaterPollution(state, field) <= plan.homesAbove && pumps <= plan.pumpsAbove) return;
    const spec = placeableSpec('water_treatment');
    if (this.#recentNet(ctx) < spec.upkeep || !this.#canPayEssential(ctx, spec.cost)) return;
    const spot = this.#spotFor(ctx, 'water_treatment');
    if (spot) ctx.dispatch({ type: 'placeBuilding', kind: 'water_treatment', x: spot.x, y: spot.y });
  }
}

/** What goes to a plant site (P4-08): the power plants that pollute the air, the waste-to-energy and treatment plants. */
function goesToSite(kind: PlaceableKind): boolean {
  if (kind === 'water_treatment' || burnsWaste(kind)) return true;
  return producesFor(kind) === 'power' && (placeableSpec(kind).air?.strength ?? 0) > 0;
}

/** Mean water pollution (positive part) under the active homes, by residents (P4-04 field). */
function homeWaterPollution(state: GameState, field: Float64Array): number {
  let residents = 0;
  let sum = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R') continue;
    const n = capacityOf(b);
    residents += n;
    sum += n * Math.max(0, footprintWaterPollution(field, state.world.width, b));
  }
  return residents === 0 ? 0 : sum / residents;
}

/**
 * The street commands' paths fitted to the terrain (`fitStreets`), as street commands again. With `joined`, only the
 * pieces that join the highway's network — directly or through each other — are kept: a piece a slope cuts off would
 * be money spent on a road to nowhere (a neighbour block's streets build it later, once they reach it).
 */
function fitted(state: GameState, commands: readonly Command[], blocked: (t: TileCoord) => boolean, joined: boolean): Command[] {
  const paths = commands.flatMap((cmd) => (cmd.type === 'buildRoad' ? [cmd.path] : []));
  const pieces = fitStreets(state, paths, blocked);
  if (!joined) return pieces.map((path) => ({ type: 'buildRoad', path }));
  const { width, height, roadNet } = state.world;
  const net = new Set<number>();
  const touches = (piece: readonly TileCoord[]): boolean =>
    piece.some((t) =>
      AROUND.some(([dx, dy]) => {
        const x = t.x + dx;
        const y = t.y + dy;
        if (x < 0 || y < 0 || x >= width || y >= height) return false;
        const i = y * width + x;
        return roadNet[i] === HIGHWAY_NET || net.has(i);
      }),
    );
  const kept = pieces.map(() => false);
  for (let grew = true; grew; ) {
    grew = false;
    pieces.forEach((piece, k) => {
      if (kept[k] || !touches(piece)) return;
      kept[k] = true;
      for (const t of piece) net.add(t.y * width + t.x);
      grew = true;
    });
  }
  return pieces.filter((_, k) => kept[k]).map((path) => ({ type: 'buildRoad', path }));
}

/** A tile and its four sides. */
const AROUND: readonly (readonly [number, number])[] = [[0, 0], [0, -1], [1, 0], [0, 1], [-1, 0]];

/**
 * Road access as it would be with `commands`' streets built (P5-01): 1 on every tile within the access radius
 * (Manhattan, BALANCE.roads) of a road joined to the highway — the roads there are and the new streets, joined side by
 * side as the road network joins them (`recomputeAccess`).
 */
function accessWith(state: GameState, commands: readonly Command[]): Uint8Array {
  const { width, height, road, roadNet } = state.world;
  const size = width * height;
  const isRoad = new Uint8Array(size);
  for (let i = 0; i < size; i++) if (road[i] !== RoadType.None) isRoad[i] = 1;
  for (const cmd of commands) if (cmd.type === 'buildRoad') for (const t of cmd.path) if (t.x >= 0 && t.y >= 0 && t.x < width && t.y < height) isRoad[t.y * width + t.x] = 1;
  const queue = new Int32Array(size);
  const joined = new Uint8Array(size);
  let tail = 0;
  for (let i = 0; i < size; i++) {
    if (roadNet[i] === HIGHWAY_NET) {
      joined[i] = 1;
      queue[tail++] = i;
    }
  }
  const radius = BALANCE.roads.accessRadius;
  const dist = new Uint8Array(size).fill(0xff);
  const step = (i: number, visit: (j: number) => void): void => {
    const x = i % width;
    if (i >= width) visit(i - width);
    if (x < width - 1) visit(i + 1);
    if (i + width < size) visit(i + width);
    if (x > 0) visit(i - 1);
  };
  for (let head = 0; head < tail; ) {
    step(queue[head++]!, (j) => {
      if (isRoad[j] === 1 && joined[j] === 0) {
        joined[j] = 1;
        queue[tail++] = j;
      }
    });
  }
  // Manhattan distance on an open grid is the 4-neighbour BFS distance: spread from the joined roads.
  for (let k = 0; k < tail; k++) dist[queue[k]!] = 0;
  for (let head = 0; head < tail; ) {
    const i = queue[head++]!;
    const d = dist[i]!;
    if (d >= radius) continue;
    step(i, (j) => {
      if (dist[j]! > d + 1) {
        dist[j] = d + 1;
        queue[tail++] = j;
      }
    });
  }
  const access = new Uint8Array(size);
  for (let i = 0; i < size; i++) if (dist[i]! <= radius) access[i] = 1;
  return access;
}

/** Whether any tile of `rect` has access in an `accessWith` layer. */
function footprintReached(access: Uint8Array, width: number, rect: TileRect): boolean {
  for (let y = rect.y; y < rect.y + rect.h; y++) for (let x = rect.x; x < rect.x + rect.w; x++) if (access[y * width + x] === 1) return true;
  return false;
}

/** What a block's share of bad land (water, too steep) adds to its score on terrain (P5-01): a tuned weight. */
const ROUGH_LAND_WEIGHT = 20;
/** A block is claimed on terrain only if this share of its tiles is good land with access (P5-01, tuned). */
const VIABLE_SHARE = 0.5;
/** ...and at least this many tiles (a narrow edge block). */
const VIABLE_MIN_LOTS = 4;

/** Pipe paths the planner lays a decision (P4-02): streets of its blocks and joins of networks. */
const MAX_PIPES_PER_DECISION = 12;
/** Power lines the planner lays a decision (P4-01): the grids it joins are usually a district or two. */
const MAX_LINES_PER_DECISION = 4;
/** Unzoned landfill land the planner keeps claimed ahead (P3-09: a 6×6 block holds 10 800 units, months of a city's waste). */
const LANDFILL_RESERVE_TILES = 16;
/** Share of a block's lots whose buildings stand at the density's stage limit before the planner raises it. */
const UPZONE_CAPPED = 0.4;
/** A new civic block is claimed only if its slot reaches this many times the best existing slot. */
const NEW_CIVIC_BLOCK_GAIN = 1.5;
/**
 * The residents a police or fire station is worth to the planner (P3-05, P3-06: no places any more): what the
 * proto-2 station held (2 500), so a new one is built where it lifts `minUse` of that (scaled by its upkeep).
 */
const STATION_RESIDENTS = 2500;
/** The most debt a bridge loan may bring, in months of the last month's taxes. */
const BRIDGE_DEBT_MONTHS = 12;
/** Condition (%) at which a plant with no land beside it is replaced on its spot even if the network goes short meanwhile. */
const IN_PLACE_LAST = 3;
/** The lowest building funding the planner sets (schools, clinics, power plants), percent. */
const FACILITY_FUNDING_FLOOR = 50;

/** A loan amount for `lack` §: whole steps of 5 000 from 5 000 up (null above the largest loan). */
function loanAmount(lack: number): number | null {
  const { step, min, max } = BALANCE.loans;
  const amount = Math.max(min, Math.ceil(lack / step) * step);
  return amount > max ? null : amount;
}

/** What the producers of `resource` give at full funding (what is left to gain before building another). */
function fullSupply(state: GameState, resource: 'power' | 'water'): number {
  let sum = 0;
  for (const b of state.buildings) {
    if (b.state === 'active' && producesFor(b.kind) === resource) sum += producerSupply(state, { ...b, funding: BALANCE.buildingFunding.default }, resource);
  }
  if (resource === 'power') for (const b of state.buildings) if (b.state === 'active' && burnsWaste(b.kind)) sum += b.output;
  return sum;
}

/** Mean crime (after the police) and health of the active homes, by residents. */
function homeMeans(state: GameState): { crime: number; health: number } {
  const crime = cityCrime(state).byId;
  let residents = 0;
  let c = 0;
  let h = 0;
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R') continue;
    const n = capacityOf(b);
    residents += n;
    c += n * (crime.get(b.id) ?? 0);
    h += n * b.health;
  }
  return residents === 0 ? { crime: 0, health: 100 } : { crime: c / residents, health: h / residents };
}

/**
 * The density blocks of `zone` need now (P5-03): the lowest that allows the next stage any of the zone's developer
 * types is about to open (the highest stage its own population opened + 1, GAME_DESIGN proto-5 §4), between `floor`
 * and `ceiling`.
 */
export function thresholdDensity(state: GameState, zone: ZoneKey, floor: ZoneDensity, ceiling: ZoneDensity): ZoneDensity {
  const order: readonly ZoneDensity[] = ['low', 'medium', 'high'];
  let stage = 1;
  for (const t of zoneTypes(zone)) {
    if (isFarmType(t)) continue;
    stage = Math.max(stage, openStage(t, state.stats.typePopulation[t]) + 1);
  }
  const need = densityFor(zone, Math.min(stage, BALANCE.stages.max[zone]));
  const at = Math.min(order.indexOf(ceiling), Math.max(order.indexOf(floor), order.indexOf(need)));
  return order[at]!;
}
