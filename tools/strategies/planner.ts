// A rule-based city planner on top of the street-grid layout: the "player" behind every autoplayer
// strategy. It zones whole blocks, keeps the zoned area near target R:C:I shares, expands when a
// zone is wanted (demand above a bound) and short of free lots, builds power plants and water pumps
// from a given month and adds more when the network runs low. It only issues ordinary commands.
//
// Proto-2 (P2-12): it zones cheap `medium` blocks until there is water and `high` ones after, raising
// built-up blocks to `high` with `setZoneDensity` when their zone is wanted; it zones landfill 2×2 by 2×2
// (proto-3 P3-09: blocks of at least 2×2) in blocks far from homes and shops (the landfill NIMBY reaches 32 tiles)
// when collection falls short and may add a recycling center and a waste-to-energy plant; it builds the
// default kind of each service (police and fire stations, primary schools, clinics — the proto-3
// catalog, P3-00; P3-15 teaches it the rest) where the service's unserved demand is largest while a
// service's coverage is below target; it adds plazas to the civic blocks; it takes the one loan when
// an essential purchase is short of money and the budget can pay it back, and lowers the funding of a
// department with spare capacity while the budget is in deficit (raising it again when coverage
// falls). Everything it knows it reads from the state, the allocation and the previews of the game.

import { BALANCE } from '../../src/core/config/balance.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND, defaultKindOf, placeableSpec, producesFor, serviceOfKind } from '../../src/core/config/civic.ts';
import type { ServiceAllocation } from '../../src/core/contracts.ts';
import type { Command } from '../../src/core/rules/commands.ts';
import { withFunding } from '../../src/core/sim/departments.ts';
import { loanPaymentDue, newLoan } from '../../src/core/sim/finance.ts';
import { isParkKind } from '../../src/core/sim/parks.ts';
import { footprintsDistance } from '../../src/core/sim/service-allocation.ts';
import { coverageField, footprintStrength } from '../../src/core/sim/coverage-field.ts';
import { capacityOf } from '../../src/core/sim/economy.ts';
import { allocateServices, serviceCoverage, type CityServices } from '../../src/core/sim/services.ts';
import { cityGenerationMilli, wasteCapacities } from '../../src/core/sim/waste.ts';
import type { GameState, PerZone } from '../../src/core/state.ts';
import {
  DensityCode,
  isZoneKey,
  RoadType,
  SERVICE_KINDS,
  ZONE_KEYS,
  ZoneType,
  type ServiceKind,
  type TileCoord,
  type PlaceableKind,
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
 * Money management. `loan`: take the one loan when an essential purchase (utility, landfill, service)
 * is short of money and the last months' operating result is at least `loanCover` × its first
 * payment. `trimFunding`: while the operating result of the last month is negative, lower the funding
 * of the service department with the most spare capacity as far as its coverage stays ≥ the service
 * target; any department whose coverage falls below the target goes back up first.
 */
export interface FinancePlan {
  loan: boolean;
  loanCover: number;
  trimFunding: boolean;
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

/**
 * The loan the planner takes, one at a time (the proto-2 habit, until P3-15 teaches it the SC4 loans):
 * 10 000, the SC4 guide's example amount (payment 123 a month over 120 months).
 */
export const PLANNER_LOAN = 10_000;

export const REASONABLE: PlannerOptions = {
  name: 'reasonable',
  description:
    'street grid from the highway, R:C:I ≈ 50:20:30 (medium, high once there is water), power at once, water in year 2, ' +
    'landfills, services by coverage from 1 000 residents, plazas, taxes 9%',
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
  finance: { loan: true, loanCover: 2, trimFunding: true },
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

/** Unserved demand of one service's consumers (the allocation's gaps, road access given). */
interface Unserved {
  x: number;
  y: number;
  w: number;
  h: number;
  units: number;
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
 * Homes the police field does not protect fully (strength below `crime.suppression.full`, P3-05), with
 * their residents as units: what a new police station should reach.
 */
function unprotectedHomes(state: GameState): Unserved[] {
  const field = coverageField(state, 'police');
  const full = BALANCE.crime.suppression.full;
  const out: Unserved[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || b.kind !== 'R' || footprintStrength(field, b) >= full) continue;
    out.push({ x: b.x, y: b.y, w: b.w, h: b.h, units: capacityOf('R', stageKeyOf(b)) });
  }
  return out;
}

/**
 * Homes, shops and factories out of fire cover (strength below `fire.covered`, P3-06), with their residents
 * and jobs as units: what a new fire station should reach.
 */
function uncoveredBuildings(state: GameState): Unserved[] {
  const field = coverageField(state, 'fire');
  const covered = BALANCE.fire.covered;
  const out: Unserved[] = [];
  for (const b of state.buildings) {
    if (b.state !== 'active' || !isZoneKey(b.kind) || footprintStrength(field, b) >= covered) continue;
    out.push({ x: b.x, y: b.y, w: b.w, h: b.h, units: capacityOf(b.kind, stageKeyOf(b)) });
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
    this.#funding(ctx);
    // A city short of power or water saves up for the plant first: nothing else is bought meanwhile.
    if (!this.#utility(ctx, 'power') || !this.#utility(ctx, 'water')) return;
    this.#landfill(ctx);
    // A waste plant that is due is saved up for, like a plant of the network.
    if (!this.#wastePlant(ctx, 'recycling_center') || !this.#wastePlant(ctx, 'waste_to_energy')) return;
    // A service short of its floor coverage in a grown city: save up for the facility, zone nothing.
    if (!this.#service(ctx)) return;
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
   * Whether an essential purchase of `cost` can be paid, taking the one loan first when that is the
   * only way and the budget can carry it (`FinancePlan`).
   */
  #canPayEssential(ctx: StrategyContext, cost: number): boolean {
    if (this.#canPay(ctx, cost)) return true;
    const f = this.options.finance;
    const { economy } = ctx.state;
    if (!f?.loan || economy.loans.length > 0) return false;
    if (economy.funds + PLANNER_LOAN - cost < this.options.reserve) return false;
    // The operating result of the last three closed months must cover the payments.
    const recent = economy.history.slice(-3);
    if (recent.length < 3) return false;
    const net = Math.min(...recent.map((m) => m.operatingNet));
    const due = loanPaymentDue(newLoan(0, PLANNER_LOAN));
    if (net < f.loanCover * (due.interest + due.principal)) return false;
    return ctx.dispatch({ type: 'takeLoan', amount: PLANNER_LOAN }).ok && this.#canPay(ctx, cost);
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
   * A power plant or water building (the toolbar's: coal plant, pump) when the network runs low. Returns
   * false while one is needed and not affordable yet: the planner then saves up (the first ones from
   * their month, more of them always — a shortage stops growth, so they may take the loan).
   */
  #utility(ctx: StrategyContext, resource: 'power' | 'water'): boolean {
    const plan = resource === 'power' ? this.options.power : this.options.water;
    if (!plan || ctx.month < plan.fromMonth) return true;
    const kind = resource === 'power' ? DEFAULT_POWER_KIND : DEFAULT_WATER_KIND;
    const { stats, buildings } = ctx.state;
    const count = buildings.filter((b) => producesFor(b.kind) === resource).length;
    if (resource === 'water' && !buildings.some((b) => producesFor(b.kind) === 'power')) return true;
    if (buildings.some((b) => producesFor(b.kind) === resource && b.state === 'construction')) return true;
    const supply = resource === 'power' ? stats.powerSupply : stats.waterSupply;
    const demand = resource === 'power' ? stats.powerDemand : stats.waterDemand;
    if (count > 0 && supply - demand >= plan.spareShare * supply) return true;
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
    if (!this.#canPay(ctx, spec.cost)) return false;
    const spot = this.#utilitySpot(ctx, kind) ?? this.#newUtilitySpot(ctx, kind);
    if (spot) ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y });
    return true;
  }


  /** Coverage target of the services (the service plan's, else 0.8). */
  get #target(): number {
    return this.options.services?.buildBelow ?? 0.8;
  }

  /**
   * One service facility where coverage is lowest (see `ServicePlan`). Returns false while a service of
   * a city of `saveFrom` residents or more is below `saveBelow` and its facility is not affordable yet:
   * the planner then saves up for it instead of zoning.
   */
  #service(ctx: StrategyContext): boolean {
    const plan = this.options.services;
    const { state } = ctx;
    if (!plan || state.stats.population < plan.fromPopulation || state.stats.waterSupply === 0) return true;
    const services = allocateServices(state);
    const order = SERVICE_KINDS.map((s) => ({ s, coverage: serviceCoverage(state, s, services) }))
      .filter((x) => x.coverage < plan.buildBelow)
      .sort((a, b) => a.coverage - b.coverage);
    const saving = (coverage: number): boolean => state.stats.population >= plan.saveFrom && coverage < plan.saveBelow;
    for (const { s, coverage } of order) {
      const kind = defaultKindOf(s);
      // A facility still being built counts as coming coverage: wait for it.
      if (state.buildings.some((b) => serviceOfKind(b.kind) === s && b.state === 'construction')) continue;
      // Below target funding first: raising it costs no construction.
      // The autoplayer never funds above 100 % (the extra 20 % buys at most +10 %, P3-02).
      if (state.economy.funding[s] < BALANCE.funding.default) continue;
      const spec = placeableSpec(kind);
      // The budget must carry the upkeep: the worst of the last three operating results covers it.
      if (this.#recentNet(ctx) < spec.upkeep) return true;
      // Police has no places (P3-05): it should reach homes without full police, at least the residents a
      // proto-2 station held times `minUse`, within half its radius (where its strength is at least half).
      // Fire likewise (P3-06): R/C/I out of fire cover, by their residents and jobs, within the square inside
      // its circle (its whole radius gives at least the edge strength, 50). Schools and health (P3-07): the
      // unserved pupils or patients within the square inside the circle of its radius, at least its places
      // times `minUse`.
      const inside = Math.floor(spec.radius * Math.SQRT1_2);
      const spot =
        s === 'police' ? this.#serviceSpot(ctx, unprotectedHomes(state), kind, Math.floor(spec.radius / 2), POLICE_STATION_RESIDENTS * plan.minUse, s)
        : s === 'fire' ? this.#serviceSpot(ctx, uncoveredBuildings(state), kind, inside, POLICE_STATION_RESIDENTS * plan.minUse, s)
        : this.#serviceSpot(ctx, unservedOf(state, services[s]), kind, inside, spec.places * plan.minUse, s);
      if (!spot) continue;
      if (!this.#canPayEssential(ctx, spec.cost + (spot.block ? this.#streetsCost(ctx, spot.block) : 0))) return !saving(coverage);
      if (spot.block && !this.#claimBlock(ctx, 'civic', false, spot.block)) return !saving(coverage);
      ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y });
      return true;
    }
    return true;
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
   * The slot of `kind`'s footprint that reaches the most unserved demand of the service: a free slot of
   * a civic block, or the first slot of a free block (claimed as civic) when that reaches clearly more.
   * Null when no slot reaches `minUnits`.
   */
  #serviceSpot(
    ctx: StrategyContext,
    unserved: readonly Unserved[],
    kind: PlaceableKind,
    radius: number,
    minUnits: number,
    service: ServiceKind,
  ): (TileCoord & { block: Block | null }) | null {
    const { w, h } = placeableSpec(kind);
    if (unserved.length === 0) return null;
    let best: (TileCoord & { block: Block | null; units: number }) | null = null;
    for (const [id, use] of this.#uses) {
      if (use !== 'civic') continue;
      for (const slot of this.#freeSlots(ctx, this.layout.blocks[id]!.rect, w, h)) {
        const units = reach(unserved, slot.x, slot.y, w, h, radius);
        if (!best || units > best.units) best = { ...slot, block: null, units };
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
      const units = reach(unserved, slot.x, slot.y, w, h, radius);
      if (!fresh || units > fresh.units) fresh = { ...slot, block, units };
    }
    if (fresh && (!best || fresh.units > NEW_CIVIC_BLOCK_GAIN * best.units)) best = fresh;
    return best && best.units >= minUnits ? best : null;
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
   * Funding (`FinancePlan.trimFunding`): a service below target at reduced funding goes back up a
   * step; while the last month ran an operating deficit, the department whose coverage stays at
   * target at the lowest level is cut to that level.
   */
  #funding(ctx: StrategyContext): void {
    const f = this.options.finance;
    const { state } = ctx;
    if (!f?.trimFunding) return;
    const { funding } = state.economy;
    const { step, default: max } = BALANCE.funding;
    const target = this.#target;
    let services: CityServices | null = null;
    for (const s of SERVICE_KINDS) {
      if (funding[s] >= max) continue;
      services ??= allocateServices(state);
      if (serviceCoverage(state, s, services) < target) ctx.dispatch({ type: 'setFunding', department: s, level: Math.min(max, funding[s] + 2 * step) });
    }
    const last = state.economy.lastMonth;
    if (!last || last.operatingNet >= 0) return;
    let best: { s: ServiceKind; level: number; saving: number } | null = null;
    for (const s of SERVICE_KINDS) {
      let upkeep = 0;
      for (const b of state.buildings) if (serviceOfKind(b.kind) === s) upkeep += placeableSpec(b.kind as PlaceableKind).upkeep;
      if (upkeep === 0) continue;
      let level = funding[s];
      while (level - step >= step && serviceCoverage(withFunding(state, s, level - step), s) >= target) level -= step;
      if (level === funding[s]) continue;
      const saving = (funding[s] - level) * upkeep;
      if (!best || saving > best.saving) best = { s, level, saving };
    }
    if (best) ctx.dispatch({ type: 'setFunding', department: best.s, level: best.level });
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
        if (world.road[i] !== RoadType.None || world.building[i] !== 0 || world.zone[i] !== ZoneType.None) return false;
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

/** Unzoned landfill land the planner keeps claimed ahead (P3-09: a 6×6 block holds 10 800 units, months of a city's waste). */
const LANDFILL_RESERVE_TILES = 16;
/** Share of a block's lots whose buildings stand at the density's stage limit before the planner raises it. */
const UPZONE_CAPPED = 0.4;
/** A new civic block is claimed only if its slot reaches this many times the best existing slot. */
const NEW_CIVIC_BLOCK_GAIN = 1.5;
/**
 * The residents a police station is worth to the planner (P3-05: no places any more): what the proto-2
 * station held (2 500), so a new one is built where it reaches `minUse` of that without full police.
 */
const POLICE_STATION_RESIDENTS = 2500;
