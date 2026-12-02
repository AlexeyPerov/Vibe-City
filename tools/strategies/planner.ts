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
// power grid without a working plant to a powered one with the cheapest power line over free land (`lineRoute`:
// roads are jumped). Where a dirty plant should stand, away from homes with a line, is P4-08's. P4-02: water goes
// only through pipes — once the city has a pump or tower it lays pipes under the streets of its blocks and joins every
// water network to the main one (`pipeRoute`); saving on pipes is P4-08's.

import { BALANCE } from '../../src/core/config/balance.ts';
import { burnsWaste, defaultKindOf, kindsOf, placeableSpec, producesFor, serviceOfKind, utilityKindsOf } from '../../src/core/config/civic.ts';
import type { ServiceAllocation } from '../../src/core/contracts.ts';
import type { Command } from '../../src/core/rules/commands.ts';
import { coverageField, footprintStrength, plannedSource, sourceStrengthAt, type CoverageService } from '../../src/core/sim/coverage-field.ts';
import { capacityOf, totalIncome } from '../../src/core/sim/economy.ts';
import { fireHazard } from '../../src/core/sim/fires.ts';
import { loanPaymentDue, loanRefusal, loansPaymentDue, newLoan, totalDebt } from '../../src/core/sim/finance.ts';
import { isEnacted, ordinanceAvailability, ordinanceCost, ordinanceNumbers } from '../../src/core/sim/ordinances.ts';
import { isParkBuilding, isParkKind } from '../../src/core/sim/parks.ts';
import { footprintsDistance } from '../../src/core/sim/service-allocation.ts';
import { allocateServices, servicePlaces, serviceCoverage, type CityServices } from '../../src/core/sim/services.ts';
import { cityCrime } from '../../src/core/sim/social.ts';
import { gridLabels, lineRoute } from '../../src/core/sim/power-grid.ts';
import { pipeRoute, waterFieldOf } from '../../src/core/sim/water-grid.ts';
import { producerSupply } from '../../src/core/sim/utilities.ts';
import { cityGenerationMilli, wasteCapacities } from '../../src/core/sim/waste.ts';
import type { GameState, PerZone } from '../../src/core/state.ts';
import {
  DensityCode,
  isZoneKey,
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
import { getBuilding, stageKeyOf } from '../../src/core/world/buildings.ts';
import type { Strategy, StrategyContext } from '../autoplayer.ts';
import { blockStreets, createLayout, neighbours, rectTiles, type Block, type Layout } from './layout.ts';

type BlockUse = ZoneKey | 'utility' | 'landfill' | 'civic';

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

/** Lower is better. */
function blockScore(layout: Layout, placement: Placement, use: BlockUse, block: Block, uses: Map<number, BlockUse>): number {
  const near = neighbours(layout, block).map((b) => uses.get(b.id));
  const around = neighbours(layout, block, true).map((b) => uses.get(b.id));
  const count = (u: BlockUse): number => near.filter((x) => x === u).length;
  const countAround = (u: BlockUse): number => around.filter((x) => x === u).length;
  const { ring, along } = block;
  // Homes and shops keep away from landfills, landfills from homes and shops (P3-09: NIMBY within 32 tiles).
  const nimby = (kinds: readonly BlockUse[]): number => NIMBY_WEIGHT * closeness(layout, block, uses, kinds);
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
        8 * countAround('I') + 40 * countAround('utility') + nimby(['landfill']) - 2 * count('C')
      );
    case 'utility':
      // Behind the industry, away from homes and shops.
      return ring * 10 + along + 30 * countAround('R') + 15 * countAround('C') + 30 * countAround('civic') - 6 * count('I');
    case 'landfill':
      // Far out, away from homes, shops and civic blocks (the NIMBY), next to the landfill there is.
      return -2 * (ring * 7 + along * 7) + nimby(['R', 'C', 'civic']) - 60 * count('landfill');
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
    if (s < mark) out.push({ x: b.x, y: b.y, w: b.w, h: b.h, units: capacityOf(b.kind, stageKeyOf(b)), lack: mark - s });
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
  readonly #zonedLots: PerZone<number> = { R: 0, C: 0, I: 0 };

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
    for (const z of ZONE_KEYS) {
      if (this.options.taxes[z] !== BALANCE.taxes.default) {
        ctx.dispatch({ type: 'setTaxRate', zone: z, rate: this.options.taxes[z] });
      }
    }
    for (const z of this.options.startBlocks) this.#expand(ctx, z);
  }

  decide(ctx: StrategyContext): void {
    this.#bridgeLoan(ctx);
    this.#funding(ctx);
    this.#connect(ctx);
    this.#pipes(ctx);
    // A city short of power or water saves up for the plant first: nothing else is bought meanwhile.
    if (!this.#utility(ctx, 'power') || !this.#utility(ctx, 'water')) return;
    this.#landfill(ctx);
    // A waste plant that is due is saved up for, like a plant of the network.
    if (!this.#wastePlant(ctx, 'recycling_center') || !this.#wastePlant(ctx, 'waste_to_energy')) return;
    // A service short of its floor coverage in a grown city: save up for the facility, zone nothing.
    if (!this.#service(ctx)) return;
    this.#ordinances(ctx);
    this.#plaza(ctx);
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
   * count as room to grow.
   */
  freeLots(ctx: StrategyContext): PerZone<number> {
    const { world } = ctx.state;
    const out: PerZone<number> = { R: 0, C: 0, I: 0 };
    const min = BALANCE.zoneGrowth.minDesirability;
    for (const [id, use] of this.#uses) {
      if (use === 'utility' || use === 'landfill' || use === 'civic') continue;
      const zone = ZoneType[use];
      for (const t of rectTiles(this.layout.blocks[id]!.rect)) {
        const i = t.y * world.width + t.x;
        if (world.zone[i] === zone && world.building[i] === 0 && (world.desirability[i] ?? 0) >= min) out[use] += 1;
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

  /** The zone of the next block, or null: some zone is wanted and short of lots; the ratio decides which. */
  #zoneToExpand(ctx: StrategyContext): ZoneKey | null {
    const o = this.options;
    const wanted = this.#wanted(ctx);
    if (wanted.length === 0) return null;
    const lag = (z: ZoneKey): number => this.#share(z) - o.shares[z];
    const best = [...wanted].sort((a, b) => lag(a) - lag(b))[0]!;
    if (this.#share(best, 36) - o.shares[best] <= o.shareTolerance) return best;
    return [...ZONE_KEYS].sort((a, b) => lag(a) - lag(b))[0]!;
  }

  #pickBlock(use: BlockUse): Block | null {
    const layout = this.layout;
    let best: Block | null = null;
    let bestScore = Infinity;
    for (const block of layout.blocks) {
      if (this.#uses.has(block.id) || block.ring < this.options.minRing) continue;
      const score = blockScore(layout, this.options.placement, use, block, this.#uses);
      if (score < bestScore) {
        best = block;
        bestScore = score;
      }
    }
    return best;
  }

  /** Density of new R/C/I blocks now: `earlyDensity` until the city has water. */
  #densityNow(ctx: StrategyContext): ZoneDensity {
    return ctx.state.stats.waterSupply > 0 ? this.options.density : this.options.earlyDensity;
  }

  /** Streets and zoning of a block for `use` (`block`, or the best free one), all or nothing on funds. */
  #claimBlock(ctx: StrategyContext, use: BlockUse, zone = true, block: Block | null = this.#pickBlock(use)): Block | null {
    if (!block) return null;
    const commands: Command[] = blockStreets(this.layout, block, this.options.connected);
    if (zone && use !== 'utility' && use !== 'landfill' && use !== 'civic') {
      commands.push({ type: 'zone', rect: block.rect, zone: use, density: this.#isSuburb(block, use) ? this.options.suburbs!.density : this.#densityNow(ctx) });
    }
    if (!this.#afford(ctx, commands)) return null;
    for (const cmd of commands) {
      const result = ctx.dispatch(cmd);
      if (cmd.type === 'zone' && (use === 'R' || use === 'C' || use === 'I') && result.ok) this.#zonedLots[use] += result.affected.length;
    }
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
   * One block raised to `density` (proto-2 §1) once the city has water: of the zones with demand above
   * the upgrade bound, the block whose most lots hold buildings the density stops (at their stage
   * limit), at least `UPZONE_CAPPED` of its lots.
   */
  #upzone(ctx: StrategyContext): void {
    const o = this.options;
    if (!o.upzone || o.earlyDensity === o.density || ctx.state.stats.waterSupply === 0) return;
    const { state } = ctx;
    const { world } = state;
    const target = DensityCode[o.density];
    let best: { rect: TileRect; capped: number } | null = null;
    for (const [id, use] of this.#uses) {
      if (use !== 'R' && use !== 'C' && use !== 'I') continue;
      if (state.economy.demand[use] <= BALANCE.growth.upgradeMinDemand) continue;
      if (this.#isSuburb(this.layout.blocks[id]!, use)) continue;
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
        const limit = BALANCE.density.maxStage[code === DensityCode.low ? 'low' : 'medium'];
        if (b && b.state === 'active' && b.level >= limit) capped += 1;
      }
      if (!below || zoned === 0 || capped / zoned < UPZONE_CAPPED) continue;
      if (!best || capped / zoned > best.capped) best = { rect, capped: capped / zoned };
    }
    if (!best) return;
    const cmd: Command = { type: 'setZoneDensity', rect: best.rect, density: o.density };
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
    }
    return this.#canPay(ctx, cost);
  }

  /**
   * Power lines (P4-01): every power grid without a working plant — a new district, a pump, a plant's own grid away
   * from the city — gets the cheapest line to a powered grid (`lineRoute`), a few a decision. Zones and buildings
   * carry the power on from there.
   */
  #connect(ctx: StrategyContext): void {
    const { state } = ctx;
    const grids = state.stats.powerGrids;
    const powered = (g: number): boolean => (grids[g - 1]?.supply ?? 0) > 0;
    if (!grids.some((g) => g.supply > 0)) return;
    const { label } = gridLabels(state);
    const seen = new Set<number>();
    let lines = 0;
    for (let i = 0; i < label.length && lines < MAX_LINES_PER_DECISION; i++) {
      const g = label[i]!;
      if (g === 0 || powered(g) || seen.has(g)) continue;
      seen.add(g);
      const route = lineRoute(state, g, powered);
      if (!route || route.length === 0) continue;
      const cmd: Command = { type: 'buildPowerLine', path: route };
      const r = ctx.preview(cmd);
      if (!r.ok || !this.#canPayEssential(ctx, r.cost)) continue;
      ctx.dispatch(cmd);
      lines += 1;
    }
  }

  /**
   * Pipes (P4-02), once the city has a pump or tower: under every street of its blocks (a few streets a decision), and
   * from every other water network to the main one (`pipeRoute`).
   */
  #pipes(ctx: StrategyContext): void {
    const { state } = ctx;
    if (!state.buildings.some((b) => producesFor(b.kind) === 'water')) return;
    const { world } = state;
    let laid = 0;
    for (const [id] of this.#uses) {
      if (laid >= MAX_PIPES_PER_DECISION) break;
      for (const cmd of blockStreets(this.layout, this.layout.blocks[id]!, this.options.connected)) {
        if (cmd.type !== 'buildRoad' || laid >= MAX_PIPES_PER_DECISION) continue;
        const path = cmd.path.filter((t) => world.road[t.y * world.width + t.x] !== RoadType.None);
        if (!path.some((t) => world.pipe[t.y * world.width + t.x] !== 1)) continue;
        const pipe: Command = { type: 'buildPipe', path: cmd.path };
        const r = ctx.preview(pipe);
        if (!r.ok || !this.#canPayEssential(ctx, r.cost)) return;
        ctx.dispatch(pipe);
        laid += 1;
      }
    }
    // Every network joined to the main one (the most supply): a pump feeds the whole city, and a district without one
    // gets its water (AP-27 shrinks the radius only where a network is short).
    const grids = state.stats.waterGrids;
    if (!grids.some((g) => g.supply > 0)) return;
    let main = 1;
    grids.forEach((g, k) => {
      if (g.supply > (grids[main - 1]?.supply ?? 0)) main = k + 1;
    });
    const { network, dist } = waterFieldOf(state);
    const seen = new Set<number>([main]);
    for (let i = 0; i < network.length && laid < MAX_PIPES_PER_DECISION; i++) {
      const n = network[i]!;
      if (dist[i] !== 0 || n === 0 || seen.has(n)) continue;
      seen.add(n);
      const g = grids[n - 1];
      if (!g || (g.demand <= 0 && g.supply <= 0)) continue; // nothing to water and nothing to give
      const route = pipeRoute(state, n, (m) => m === main);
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
    const spot = this.#utilitySpot(ctx, kind) ?? this.#newUtilitySpot(ctx, kind);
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
    const spot = this.#utilitySpot(ctx, kind) ?? this.#newUtilitySpot(ctx, kind);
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
    for (const cmd of blockStreets(this.layout, block, this.options.connected)) {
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
        const n = units(slot.x, slot.y);
        if (!best || n > best.units) best = { ...slot, block: null, units: n };
      }
    }
    let fresh: (TileCoord & { block: Block | null; units: number }) | null = null;
    for (const block of this.layout.blocks) {
      if (this.#uses.has(block.id) || block.ring < this.options.minRing) continue;
      const slot = this.#freeSlots(ctx, block.rect, w, h)[0];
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
    for (const [id, use] of this.#uses) {
      if (use !== 'civic') continue;
      const r = this.layout.blocks[id]!.rect;
      const parks = state.buildings.filter((b) => isParkKind(b.kind) && b.x >= r.x && b.y >= r.y && b.x < r.x + r.w && b.y < r.y + r.h);
      if (parks.length >= plan.perCivicBlock) continue;
      // The last free slot: services take the first ones.
      const slot = this.#freeSlots(ctx, r, spec.w, spec.h).at(-1);
      if (!slot) continue;
      ctx.dispatch({ type: 'placeBuilding', kind: 'plaza', x: slot.x, y: slot.y });
      return;
    }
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

  /**
   * The power plants (not the waste-to-energy plant: its funding is what it burns) at the lowest common funding
   * (50–100 %, step 5) that gives the network its demand with the power plan's spare share.
   */
  #plantFunding(ctx: StrategyContext): void {
    const { state } = ctx;
    const spare = this.options.power?.spareShare ?? 0.2;
    let full = 0;
    let fixed = 0;
    const plants = [];
    for (const b of state.buildings) {
      if (b.state !== 'active') continue;
      if (burnsWaste(b.kind)) fixed += b.output;
      else if (producesFor(b.kind) === 'power') {
        plants.push(b);
        full += placeableSpec(b.kind as UtilityKind).output?.amount ?? 0;
      }
    }
    if (full === 0) return;
    const { step, default: top } = BALANCE.buildingFunding;
    const share = (state.stats.powerDemand * (1 + spare) - fixed) / full;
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
      for (const t of rectTiles(this.layout.blocks[id]!.rect)) if (world.zone[t.y * world.width + t.x] !== ZoneType.Landfill) left += 1;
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
    return true;
  }

  /** Plants (and waste plants) fill slots of their footprint from the block's first row, single lots (pumps) from its last one. */
  #utilitySpot(ctx: StrategyContext, kind: PlaceableKind): TileCoord | null {
    const { w, h } = placeableSpec(kind);
    for (const [id, use] of this.#uses) {
      if (use !== 'utility') continue;
      const r = this.layout.blocks[id]!.rect;
      if (w * h > 1) {
        const slot = this.#freeSlots(ctx, r, w, h)[0];
        if (slot) return slot;
      } else {
        for (let y = r.y + r.h - 1; y >= r.y; y--) {
          for (let x = r.x + r.w - 1; x >= r.x; x--) if (this.#free(ctx, x, y, 1, 1)) return { x, y };
        }
      }
    }
    return null;
  }

  #newUtilitySpot(ctx: StrategyContext, kind: PlaceableKind): TileCoord | null {
    return this.#claimBlock(ctx, 'utility') ? this.#utilitySpot(ctx, kind) : null;
  }
}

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
    const n = capacityOf('R', stageKeyOf(b));
    residents += n;
    c += n * (crime.get(b.id) ?? 0);
    h += n * b.health;
  }
  return residents === 0 ? { crime: 0, health: 100 } : { crime: c / residents, health: h / residents };
}
