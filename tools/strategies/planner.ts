// A rule-based city planner on top of the street-grid layout: the "player" behind every autoplayer
// strategy. It zones whole blocks, keeps the zoned area near target R:C:I shares, expands when a
// zone is wanted (demand above a bound) and short of free lots, builds power plants and water pumps
// from a given month and adds more when the network runs low, and zones a landfill block when the
// landfills cannot take the month's waste (proto-2, P2-06). It only issues ordinary commands.

import { BALANCE } from '../../src/core/config/balance.ts';
import { placeableSpec, serviceBuildingKind } from '../../src/core/config/civic.ts';
import { allocateService, cityCoverage } from '../../src/core/sim/services.ts';
import { generationMilliOf, wasteCapacities } from '../../src/core/sim/waste.ts';
import { SERVICE_KINDS } from '../../src/core/types.ts';
import type { Command } from '../../src/core/rules/commands.ts';
import type { PerZone } from '../../src/core/state.ts';
import { RoadType, ZONE_KEYS, ZoneType, type TileCoord, type TileRect, type UtilityKind, type ZoneDensity, type ZoneKey } from '../../src/core/types.ts';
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
 * When the planner zones landfill (proto-2 §5): from `fromMonth`, whenever the landfills' monthly
 * intake is below `intakeShare` × the month's generation, or their free room below `roomMonths` months
 * of it, one more row of a landfill block. Blocks are placed like utility blocks, away from homes.
 */
export interface LandfillPlan {
  fromMonth: number;
  intakeShare: number;
  roomMonths: number;
}

/**
 * When the planner builds police, fire stations, schools and hospitals (proto-2 §3): once the city has
 * `fromPopulation` residents and water, one facility a decision for the service whose demand is
 * covered least, while its coverage is below `minCoverage`. Facilities go to civic blocks among homes.
 */
export interface ServicePlan {
  fromPopulation: number;
  minCoverage: number;
  /** At most this many facilities of each kind per `perResidents` residents (at least one). */
  perResidents: number;
}

export interface PlannerOptions {
  name: string;
  description: string;
  /** Tax rates set on the first day (percent). */
  taxes: PerZone<number>;
  /** Target shares of the zoned area. */
  shares: PerZone<number>;
  /**
   * Density of every zoned block (proto-2 §1). `high` keeps the stages and merges of the first
   * prototype's baseline; choosing densities by need is P2-12's.
   */
  density: ZoneDensity;
  placement: Placement;
  power: UtilityPlan | null;
  water: UtilityPlan | null;
  landfill: LandfillPlan | null;
  services: ServicePlan | null;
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
}

export const REASONABLE: PlannerOptions = {
  name: 'reasonable',
  description: 'street grid from the highway, R:C:I ≈ 50:20:30 at high density, power in year 2, water in year 3, taxes 7%',
  taxes: { R: 7, C: 7, I: 7 },
  shares: { R: 0.5, C: 0.2, I: 0.3 },
  density: 'high',
  placement: 'reasonable',
  power: { fromMonth: 12, spareShare: 0.2 },
  water: { fromMonth: 24, spareShare: 0.2 },
  landfill: { fromMonth: 6, intakeShare: 1.5, roomMonths: 24 },
  services: { fromPopulation: 4000, minCoverage: 0.8, perResidents: 8000 },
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

/** Lower is better. */
function blockScore(layout: Layout, placement: Placement, use: BlockUse, block: Block, uses: Map<number, BlockUse>): number {
  const near = neighbours(layout, block).map((b) => uses.get(b.id));
  const around = neighbours(layout, block, true).map((b) => uses.get(b.id));
  const count = (u: BlockUse): number => near.filter((x) => x === u).length;
  const countAround = (u: BlockUse): number => around.filter((x) => x === u).length;
  const { ring, along } = block;
  switch (use) {
    case 'I':
      // Along the highway (logistics), a little away from the centre and from homes.
      return ring * 10 + Math.abs(along - 2) + 4 * countAround('R');
    case 'C':
      // Downtown at the highway entrance and shops among the homes (desirability of R), away from plants.
      return along * 2 + (ring - 1) * 2 - 6 * count('R') + 4 * count('I') + 15 * countAround('utility');
    case 'civic':
    case 'R':
      if (placement === 'industry-next-to-homes' && use === 'R') {
        return Math.abs(ring - 2) * 4 + along * 3 - (count('I') > 0 ? 20 : 0);
      }
      // Quiet streets: not next to the highway, away from industry and plants (pollution reaches ~8 tiles).
      return (
        Math.abs(ring - 2) * 4 + along * 3 + (ring === 1 ? 8 : 0) + 25 * Math.min(1, count('I')) +
        8 * countAround('I') + 40 * countAround('utility') - 2 * count('C')
      );
    case 'utility':
    case 'landfill':
      // Behind the industry, away from homes and shops.
      return ring * 10 + along + 30 * countAround('R') + 15 * countAround('C') - 6 * count('I');
  }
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
      if (this.options.taxes[z] !== BALANCE.economy.tax.default) {
        ctx.dispatch({ type: 'setTaxRate', zone: z, rate: this.options.taxes[z] });
      }
    }
    for (const z of this.options.startBlocks) this.#expand(ctx, z);
  }

  decide(ctx: StrategyContext): void {
    this.#utility(ctx, 'power_plant');
    this.#utility(ctx, 'water_pump');
    this.#landfill(ctx);
    this.#service(ctx);
    for (let n = 0; n < this.options.maxExpansionsPerDecision; n++) {
      const zone = this.#zoneToExpand(ctx);
      if (!zone || !this.#expand(ctx, zone)) break;
    }
  }

  /** Free (unbuilt) lots of each zone in the planner's blocks. */
  freeLots(ctx: StrategyContext): PerZone<number> {
    const { world } = ctx.state;
    const out: PerZone<number> = { R: 0, C: 0, I: 0 };
    for (const [id, use] of this.#uses) {
      if (use === 'utility' || use === 'landfill' || use === 'civic') continue;
      const zone = ZoneType[use];
      for (const t of rectTiles(this.layout.blocks[id]!.rect)) {
        const i = t.y * world.width + t.x;
        if (world.zone[i] === zone && world.building[i] === 0) out[use] += 1;
      }
    }
    return out;
  }

  #share(zone: ZoneKey, extra = 0): number {
    const total = this.#zonedLots.R + this.#zonedLots.C + this.#zonedLots.I + extra;
    return total === 0 ? 0 : (this.#zonedLots[zone] + extra) / total;
  }

  /** The zone of the next block, or null: some zone is wanted and short of lots; the ratio decides which. */
  #zoneToExpand(ctx: StrategyContext): ZoneKey | null {
    const { demand } = ctx.state.economy;
    const free = this.freeLots(ctx);
    const o = this.options;
    const wanted = ZONE_KEYS.filter(
      (z) => demand[z] > o.expandDemand && free[z] < Math.max(o.minFreeLots, o.freeShare * this.#zonedLots[z]),
    );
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

  /** Streets and zoning of a new block for `use`, all or nothing on funds. Returns whether it was built. */
  #claimBlock(ctx: StrategyContext, use: BlockUse, zone = true): Block | null {
    const block = this.#pickBlock(use);
    if (!block) return null;
    const commands: Command[] = blockStreets(this.layout, block, this.options.connected);
    if (zone && use !== 'utility' && use !== 'landfill' && use !== 'civic') commands.push({ type: 'zone', rect: block.rect, zone: use, density: this.options.density });
    if (!this.#afford(ctx, commands)) return null;
    for (const cmd of commands) {
      const result = ctx.dispatch(cmd);
      if (cmd.type === 'zone' && (use === 'R' || use === 'C' || use === 'I') && result.ok) this.#zonedLots[use] += result.affected.length;
    }
    this.#uses.set(block.id, use);
    return block;
  }

  #expand(ctx: StrategyContext, zone: ZoneKey): boolean {
    return this.#claimBlock(ctx, zone) !== null;
  }

  #canPay(ctx: StrategyContext, cost: number): boolean {
    return ctx.state.economy.funds - cost >= this.options.reserve;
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

  #utility(ctx: StrategyContext, kind: UtilityKind): void {
    const plan = kind === 'power_plant' ? this.options.power : this.options.water;
    if (!plan || ctx.month < plan.fromMonth) return;
    const { stats, buildings } = ctx.state;
    const count = buildings.filter((b) => b.kind === kind).length;
    if (kind === 'water_pump' && !buildings.some((b) => b.kind === 'power_plant')) return;
    const supply = kind === 'power_plant' ? stats.powerSupply : stats.waterSupply;
    const demand = kind === 'power_plant' ? stats.powerDemand : stats.waterDemand;
    if (count > 0 && supply - demand >= plan.spareShare * supply) return;
    if (!this.#canPay(ctx, BALANCE.utilities[kind].cost)) return;
    const spot = this.#utilitySpot(ctx, kind) ?? this.#newUtilitySpot(ctx, kind);
    if (spot) ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y });
  }

  /**
   * Landfill rows when intake or room falls short of the city's waste: one row of a landfill block a
   * decision (a small town pays for a few tiles, not a whole block), a new block once the last is full.
   */
  #landfill(ctx: StrategyContext): void {
    const plan = this.options.landfill;
    if (!plan || ctx.month < plan.fromMonth) return;
    let milli = 0;
    for (const b of ctx.state.buildings) milli += generationMilliOf(b);
    const generation = milli / BALANCE.waste.fixedPoint;
    if (generation === 0) return;
    const caps = wasteCapacities(ctx.state);
    if (caps.intake >= plan.intakeShare * generation && caps.landfillFree >= plan.roomMonths * generation) return;
    const row = this.#landfillRow(ctx) ?? (this.#claimBlock(ctx, 'landfill', false) ? this.#landfillRow(ctx) : null);
    if (!row) return;
    const cmd: Command = { type: 'zoneLandfill', rect: row };
    const r = ctx.preview(cmd);
    if (r.ok && this.#canPay(ctx, r.cost)) ctx.dispatch(cmd);
  }

  /** One service facility where coverage is lowest (see `ServicePlan`). */
  #service(ctx: StrategyContext): void {
    const plan = this.options.services;
    const { state } = ctx;
    if (!plan || state.stats.population < plan.fromPopulation || state.stats.waterSupply === 0) return;
    let worst: (typeof SERVICE_KINDS)[number] | null = null;
    let worstCoverage = plan.minCoverage;
    for (const service of SERVICE_KINDS) {
      const kind = serviceBuildingKind(service);
      // A facility still being built counts as coming coverage: wait for it.
      const built = state.buildings.filter((b) => b.kind === kind);
      if (built.some((b) => b.state === 'construction')) continue;
      if (built.length >= Math.max(1, Math.floor(state.stats.population / plan.perResidents))) continue;
      const coverage = cityCoverage(allocateService(state, service));
      if (coverage < worstCoverage) {
        worst = service;
        worstCoverage = coverage;
      }
    }
    if (!worst) return;
    const kind = serviceBuildingKind(worst);
    if (!this.#canPay(ctx, placeableSpec(kind).cost)) return;
    const spot = this.#civicSpot(ctx) ?? (this.#claimBlock(ctx, 'civic', false) ? this.#civicSpot(ctx) : null);
    if (spot) ctx.dispatch({ type: 'placeBuilding', kind, x: spot.x, y: spot.y });
  }

  /** A free 2×2 slot of a civic block. */
  #civicSpot(ctx: StrategyContext): TileCoord | null {
    for (const [id, use] of this.#uses) {
      if (use !== 'civic') continue;
      const r = this.layout.blocks[id]!.rect;
      for (let y = r.y; y + 1 < r.y + r.h; y += 2) {
        for (let x = r.x; x + 1 < r.x + r.w; x += 2) if (this.#free(ctx, x, y, 2)) return { x, y };
      }
    }
    return null;
  }

  /** The first row of a landfill block that is not landfill yet. */
  #landfillRow(ctx: StrategyContext): TileRect | null {
    const { world } = ctx.state;
    for (const [id, use] of this.#uses) {
      if (use !== 'landfill') continue;
      const r = this.layout.blocks[id]!.rect;
      for (let y = r.y; y < r.y + r.h; y++) {
        if (world.zone[y * world.width + r.x] !== ZoneType.Landfill) return { x: r.x, y, w: r.w, h: 1 };
      }
    }
    return null;
  }

  #free(ctx: StrategyContext, x: number, y: number, side: number): boolean {
    const { world } = ctx.state;
    for (let dy = 0; dy < side; dy++) {
      for (let dx = 0; dx < side; dx++) {
        const i = (y + dy) * world.width + x + dx;
        if (world.road[i] !== RoadType.None || world.building[i] !== 0) return false;
      }
    }
    return true;
  }

  /** Plants fill 2×2 slots from the block's first row, pumps single lots from its last one. */
  #utilitySpot(ctx: StrategyContext, kind: UtilityKind): TileCoord | null {
    for (const [id, use] of this.#uses) {
      if (use !== 'utility') continue;
      const r = this.layout.blocks[id]!.rect;
      if (kind === 'power_plant') {
        for (let y = r.y; y + 1 < r.y + r.h; y += 2) {
          for (let x = r.x; x + 1 < r.x + r.w; x += 2) if (this.#free(ctx, x, y, 2)) return { x, y };
        }
      } else {
        for (let y = r.y + r.h - 1; y >= r.y; y--) {
          for (let x = r.x + r.w - 1; x >= r.x; x--) if (this.#free(ctx, x, y, 1)) return { x, y };
        }
      }
    }
    return null;
  }

  #newUtilitySpot(ctx: StrategyContext, kind: UtilityKind): TileCoord | null {
    return this.#claimBlock(ctx, 'utility') ? this.#utilitySpot(ctx, kind) : null;
  }
}
