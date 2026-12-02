// What the info panel shows about one tile (T13): zone, road and access, the building on it with
// its capacity and needs, the derived layers and why it does not grow (T15). Proto-2 (P2-11): the
// lot's density and stage limit, a home's or workplace's services, indicators and street backlog, a
// civic building's status, funding, capacity and load, a park's contribution, a landfill tile's mass
// and when it can be dezoned, and the desirability breakdown — all from core/sim/diagnostics.ts and the
// helpers growth itself uses. Plain data built from the GameState, DOM-free.

import { placeableSpec } from '../core/config/civic.ts';
import type { FacilityStatus, WasteMassReport } from '../core/contracts.ts';
import { HIGHWAY_NET } from '../core/rules/roads.ts';
import {
  desirabilityDrags,
  getDevelopmentBlockers,
  growthChance,
  growthReport,
  type Blocker,
  type DesirabilityDrag,
  type GrowthCheck,
  type GrowthStep,
} from '../core/sim/blockers.ts';
import { monthIndexOf } from '../core/sim/clock.ts';
import {
  densityLimit,
  diagnosticsContext,
  facilityDiagnostics,
  landfillDiagnostics,
  parkDiagnostics,
  shortageView,
  zoneDiagnostics,
  type DensityLimit,
  type DiagnosticsContext,
  type FacilityDiagnostics,
  type LandfillDiagnostics,
  type ParkDiagnostics,
  type ShortageView,
  type ZoneDiagnostics,
} from '../core/sim/diagnostics.ts';
import { capacityOf } from '../core/sim/economy.ts';
import { desirabilityTermsAt, type DesirabilityTerms } from '../core/sim/fields.ts';
import { buildingUpkeepOf, roundMoney } from '../core/sim/finance.ts';
import { isParkBuilding } from '../core/sim/parks.ts';
import { facilityStatus } from '../core/sim/services.ts';
import { consumptionFactor, consumptionOf, producerSupply } from '../core/sim/utilities.ts';
import { wearInfo, type WearInfo } from '../core/sim/wear.ts';
import { pumpPolluted, waterPollutionField } from '../core/sim/water-pollution.ts';
import type { GameState } from '../core/state.ts';
import {
  buildingClassOf,
  isRciZone,
  isZoneKey,
  RoadType,
  ZoneType,
  zoneKeyOf,
  type BuildingClass,
  type BuildingKind,
  type BuildingLevel,
  type BuildingState,
  type StageKey,
  type ZoneKey,
} from '../core/types.ts';
import { getBuildingAt, stageKeyOf, type Building } from '../core/world/buildings.ts';
import { buildingFundingView, type BuildingFundingView } from './ui-management.ts';
import { streetWasteAt } from '../core/world/waste-store.ts';
import { idx, inBounds } from '../core/world/world.ts';

export interface UtilityOutput {
  resource: 'power' | 'water';
  /** Output a month while working (MWh or m³): a power plant's at its funding (`producerSupply`, P3-10). */
  capacity: number;
  /** Output a month at 100 % funding (the catalog's). */
  nominal: number;
  /** Output a month at its funding if it were new (`wear` 0, P4-03): `capacity` over this is what age took. */
  asNew: number;
  /** Producing now (a plant: road access and output, P4-01; a pump: on the road network with power from its grid). */
  working: boolean;
  /** A water pump or tower standing in water polluted above 512 (P4-04): it pumps nothing. */
  polluted: boolean;
}

export interface BuildingDetails {
  id: number;
  kind: BuildingKind;
  /** R/C/I (`zone`), power plant or water pump (`utility`), park, service or waste plant (`civic`). */
  class: BuildingClass;
  level: BuildingLevel;
  w: number;
  h: number;
  /** Stage of an R/C/I building, `big` for a merged 2×2; `null` for every other kind. */
  stage: StageKey | null;
  state: BuildingState;
  /** Residents (R) or jobs (C, I) while active; 0 under construction or abandoned. */
  capacity: number;
  capacityUnit: 'residents' | 'jobs' | null;
  /** Power plant and water pump: what they produce. */
  output: UtilityOutput | null;
  /** Monthly upkeep now: at the building's funding — its own or its department's (P3-02); water buildings fixed. */
  upkeep: number;
  /** Monthly upkeep at 100% funding (the catalog). */
  upkeepFull: number;
  /**
   * Whether a civic building works and the first reason if not (`facilityStatus`: construction, no
   * road, no power, no water, no funding); upkeep is due either way. `null` for R/C/I and utilities.
   */
  status: FacilityStatus | null;
  /** Consumption on the current stage while active. */
  powerUse: number;
  waterUse: number;
  /** Whole months since the building appeared. */
  ageMonths: number;
  /** Days left until construction ends; `null` unless under construction. */
  readyInDays: number | null;
  /** Months in a row without the requirements of its stage. */
  troubleMonths: number;
  /** Abandoned by decline or by a local fire (P2-06), a ruin by an explosion (P4-03) or a sinkhole (P4-05); `none` otherwise. */
  abandonCause: Building['abandonCause'];
  /**
   * Plants and water buildings (P4-03): condition, output and upkeep factors by share of life, the load of its
   * network, aging speed and years left; `null` for kinds without a life.
   */
  wear: WearInfo | null;
  /** R/C/I: services, indicators, backlog and density (P2-11); `null` for other kinds. */
  zoneInfo: ZoneDiagnostics | null;
  /** Service buildings and waste plants: status, funding, capacity and load (P2-11). */
  facility: FacilityDiagnostics | null;
  /** Parks and plazas: what they add to the lots around them (P2-11). */
  park: ParkDiagnostics | null;
  /**
   * The building window's funding (P3-13): police, fire, schools, health, power plants and the waste-to-energy
   * plant — its own staff (and bus or ambulance) funding, what it gives, its department's strike; `null` for
   * kinds that follow their department or have no funding.
   */
  funding: BuildingFundingView | null;
}

/** "Why isn't it growing?" (T15; the checklist of the next step, P2-D51). */
export interface TileGrowth {
  /**
   * Reasons outside the checklist, most urgent first: losing the current stage (`decline`), construction,
   * abandonment, fully grown, a tile that is no lot (`growthReport`).
   */
  status: Blocker[];
  /** The step the checklist is about: a first building, stage 2 or 3, a 2×2 merge; `null` when there is none. */
  next: GrowthStep | null;
  /** Every condition of `next`, met or not, in the order to fix them (the first unmet one first). */
  checks: GrowthCheck[];
  /** Monthly chance of the next step when nothing blocks it; `null` when no step is possible. */
  chance: number | null;
  /**
   * A building failing its stage: the months of trouble its cause allows (`troubleLimit`: 2 without a road, 6
   * without power or water, P3-08); `null` otherwise.
   */
  troubleLimit: number | null;
  /** What pulls the tile's desirability down, worst first — only when low desirability is a reason. */
  drags: { term: DesirabilityDrag; value: number }[];
}

/** Every term of the tile's desirability now, from `desirabilityTermsAt` (the function the layer uses). */
export interface DesirabilityBreakdown {
  terms: DesirabilityTerms;
  /** The layer value growth reads (recomputed at the month close; `terms.total` is the value now). */
  layer: number;
}

export interface TileDetails {
  x: number;
  y: number;
  zone: ZoneKey | null;
  /** Zoned landfill (proto-2 §5.3). */
  landfill: LandfillDiagnostics | null;
  road: 'road' | 'highway' | null;
  /** A road tile that is part of the highway's network. */
  roadConnected: boolean;
  /** A road connected to the highway within reach (GAME_DESIGN §3). */
  access: boolean;
  tree: boolean;
  power: boolean;
  water: boolean;
  /** Air pollution of the pollution layer, SC4 scale 0..255, as of the last recompute (P3-08). */
  pollution: number;
  /** Water pollution of the tile, signed SC4 scale (negative: a treatment plant cleans it), whole units (P4-04). */
  waterPollution: number;
  desirability: number;
  /** R/C/I lot or building: its density and the stage it allows (the building's footprint for a building). */
  density: DensityLimit | null;
  /** R/C/I lot or building: the desirability terms (`null` elsewhere). */
  breakdown: DesirabilityBreakdown | null;
  /** Shortage penalties now: population ramp × v1 transition (shown next to the service terms). */
  shortage: ShortageView;
  /** A street pile on this tile (waste of a building that is gone), units. */
  pile: number;
  building: BuildingDetails | null;
  /** Why the tile does not develop; `null` on utilities, civic buildings and landfills (they never grow). */
  growth: TileGrowth | null;
}

/** What the details read besides the state: the moment's allocation and the last waste report. */
export interface DetailsContext {
  /** The moment's allocation and risks, made on first use (the snapshot shares one). */
  diagnostics?: () => DiagnosticsContext;
  wasteReport?: WasteMassReport | null;
}

function describeGrowth(state: GameState, x: number, y: number, terms: DesirabilityTerms | null): TileGrowth {
  const report = growthReport(state, x, y);
  const blockers = getDevelopmentBlockers(state, x, y, report);
  const low = blockers.some((b) => b.code === 'low_desirability');
  return {
    status: report.status,
    next: report.next,
    checks: report.checks,
    chance: growthChance(state, x, y, blockers),
    troubleLimit: report.troubleLimit,
    drags: low ? desirabilityDrags(state, x, y, terms) : [],
  };
}

function describeBuilding(state: GameState, b: Building, ctx: () => DiagnosticsContext, wasteReport: WasteMassReport | null): BuildingDetails {
  const { world } = state;
  const active = b.state === 'active';
  const cls = buildingClassOf(b.kind);
  let stage: StageKey | null = null;
  let capacity = 0;
  let capacityUnit: BuildingDetails['capacityUnit'] = null;
  let output: UtilityOutput | null = null;
  let upkeep = 0;
  let upkeepFull = 0;
  let zoneInfo: ZoneDiagnostics | null = null;
  let facility: FacilityDiagnostics | null = null;
  let park: ParkDiagnostics | null = null;
  if (isZoneKey(b.kind)) {
    stage = stageKeyOf(b);
    capacityUnit = b.kind === 'R' ? 'residents' : 'jobs';
    capacity = active ? capacityOf(b.kind, stage) : 0;
    zoneInfo = zoneDiagnostics(state, ctx(), b);
  } else {
    const spec = placeableSpec(b.kind);
    upkeepFull = spec.upkeep;
    upkeep = roundMoney(buildingUpkeepOf(state, b));
    if (spec.class === 'utility') {
      // A producer's output; the water treatment plant has none (it cleans water, P4-04: its own lines come with P4-07).
      if (spec.output) {
        const resource = spec.output.resource;
        const i = idx(world, b.x, b.y);
        const capacity = producerSupply(state, b, resource);
        const asNew = producerSupply(state, { ...b, wear: 0 }, resource);
        const polluted = resource === 'water' && pumpPolluted(waterPollutionField(state), world.width, b);
        output = { resource, capacity, nominal: spec.capacity, asNew, polluted, working: active && !polluted && capacity > 0 && world[resource][i] === 1 };
      }
    } else if (isParkBuilding(b)) {
      park = parkDiagnostics(state, b);
    } else {
      facility = facilityDiagnostics(state, ctx(), b, wasteReport);
    }
  }
  return {
    id: b.id,
    kind: b.kind,
    class: cls,
    level: b.level,
    w: b.w,
    h: b.h,
    stage,
    state: b.state,
    capacity,
    capacityUnit,
    output,
    upkeep,
    upkeepFull,
    status: cls === 'civic' ? facilityStatus(state, b) : null,
    powerUse: consumptionOf(b, 'power', consumptionFactor(state, 'power')),
    waterUse: consumptionOf(b, 'water', consumptionFactor(state, 'water')),
    ageMonths: Math.max(0, monthIndexOf(state.tick) - monthIndexOf(b.bornAt)),
    readyInDays: b.state === 'construction' ? Math.max(0, b.readyAt - state.tick) : null,
    troubleMonths: b.troubleMonths,
    abandonCause: b.abandonCause,
    wear: wearInfo(state, b),
    zoneInfo,
    facility,
    park,
    funding: isZoneKey(b.kind) ? null : buildingFundingView(state, b.id),
  };
}

/**
 * Details of tile (x, y); `null` outside the map. `context` shares one service allocation between
 * several questions (the snapshot builds it once); without it one is made when the tile needs it.
 */
export function describeTile(state: GameState, x: number, y: number, context: DetailsContext = {}): TileDetails | null {
  const { world } = state;
  if (!inBounds(world, x, y)) return null;
  const i = idx(world, x, y);
  const road = world.road[i];
  const building = getBuildingAt(state, x, y);
  let diagnostics: DiagnosticsContext | null = null;
  const ctx = (): DiagnosticsContext => (diagnostics ??= context.diagnostics?.() ?? diagnosticsContext(state));
  const zoneCode = world.zone[i] ?? 0;
  const rci = building ? isZoneKey(building.kind) : isRciZone(zoneCode) && road === RoadType.None;
  const breakdown: DesirabilityBreakdown | null = rci
    ? { terms: desirabilityTermsAt(state, x, y), layer: world.desirability[i] ?? 0 }
    : null;
  return {
    x,
    y,
    zone: zoneKeyOf(zoneCode),
    landfill: zoneCode === ZoneType.Landfill ? landfillDiagnostics(state, i) : null,
    road: road === RoadType.Highway ? 'highway' : road === RoadType.Road ? 'road' : null,
    roadConnected: road !== RoadType.None && world.roadNet[i] === HIGHWAY_NET,
    access: world.access[i] === 1,
    tree: (world.tree[i] ?? 0) > 0,
    power: world.power[i] === 1,
    water: world.water[i] === 1,
    pollution: world.pollution[i] ?? 0,
    waterPollution: Math.round(waterPollutionField(state)[i] ?? 0),
    desirability: world.desirability[i] ?? 0,
    density: rci ? densityLimit(state, building ?? { x, y, w: 1, h: 1 }, building) : null,
    breakdown,
    shortage: shortageView(state),
    pile: streetWasteAt(state.waste, i),
    building: building ? describeBuilding(state, building, ctx, context.wasteReport ?? null) : null,
    // Only R/C/I lots grow; utilities, civic buildings and landfills have no development blockers.
    growth: (building && !isZoneKey(building.kind)) || zoneCode === ZoneType.Landfill ? null : describeGrowth(state, x, y, breakdown?.terms ?? null),
  };
}
