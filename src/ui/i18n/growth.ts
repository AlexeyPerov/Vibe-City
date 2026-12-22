// "Why isn't it growing?" (T15): one line per status reason and per condition of the next step's
// checklist (`growthReport`, P2-D51), with its numbers, and the overlay names, legends and hints.
// Numbers of the rules come from BALANCE or the report itself.

import { BALANCE } from '../../core/config/balance.ts';
import type { Blocker, BlockerCode, DesirabilityDrag, GrowthCheck, GrowthCheckCode, GrowthStep } from '../../core/sim/blockers.ts';
import type { NetworkDiagnosis } from '../../core/sim/network-diagnosis.ts';
import { DensityCode, densityOf, type ZoneKey } from '../../core/types.ts';
import { isDataMode, type DensityLevel, type LegendItem, type OverlayCategory, type OverlayKind } from '../../render/overlay-modes.ts';
import { mapTexts } from './diagnostics.ts';
import { formatAmount, formatCount, formatSigned } from '../format.ts';

const RADIUS = BALANCE.roads.accessRadius;
const OCC = BALANCE.occupancy;
const BANDS = BALANCE.stages.bands;

const zoneNouns: Record<ZoneKey, string> = { R: 'homes', C: 'shops', I: 'industry' };

/** "stage 2"; a reason of an empty lot has no stage: its first building (P3-08: power, desirability). */
function goal(stage: number | undefined): string {
  return stage === undefined ? 'a new building' : `stage ${stage}`;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const months = (n: number): string => `${formatCount(n)} ${n === 1 ? 'month' : 'months'}`;
const days = (n: number): string => `${formatCount(n)} ${n === 1 ? 'day' : 'days'}`;

type Texts = { [K in BlockerCode]: (b: Blocker, noun: string) => string };

const v = (b: Blocker): number => b.value ?? 0;
/** Housing demand held down by a town without electricity (D-43). */
const noPower = (b: Blocker): string => (b.noPower ? ': nobody moves to a town without power, build a power plant' : '');
const req = (b: Blocker): number => b.required ?? 0;
/** A `DensityCode` of `density_limit` as a word. */
const densityName = (code: number): string => densityOf(code) ?? 'none';

/**
 * Why a tile has no power or water, from the networks (P4-07, `network-diagnosis.ts`): what is wrong and what fixes it,
 * with the numbers — the line a gap needs, the distance to the nearest pipe, the share of use the pumps cover.
 */
export function networkCauseText(d: NetworkDiagnosis): string {
  switch (d.cause) {
    case 'rolling_blackout':
      return `dark this month: a rolling blackout in its grid (${formatAmount(d.demand)} MWh used, ${formatAmount(d.supply)} made)`;
    case 'power_short':
      return 'its grid has no power to spare';
    case 'no_power_reach':
      return d.distance !== null
        ? `no powered grid within ${d.reach} tiles: a power line of ${tiles(d.distance)} would connect it`
        : `no powered grid within ${d.reach} tiles and no way for a power line to it`;
    case 'grid_without_plant':
      return 'no working power plant in the city: build one';
    case 'no_pipe_reach':
      return d.distance !== null
        ? `${tiles(d.distance)} from the nearest pipe (water reaches ${d.reach})`
        : `no pipe nearby (water reaches ${d.reach} tiles from a pipe)`;
    case 'water_radius_shrunk':
      return `water radius shrunk: the pumps cover ${formatCount(Math.floor((d.share ?? 0) * 100))}% of use and the farthest go dry (${tiles(d.distance ?? 0)} from the pipes)`;
    case 'pump_polluted':
      return `the pumps of its pipes stand in polluted water (they stop above ${BALANCE.waterPollution.pumpStopsAbove})`;
    case 'pipe_broken':
      return 'a broken pipe cuts it off from the pumps';
    case 'network_without_pump':
      return 'its pipes have no working water pump or tower';
    case 'water_short':
      return 'its pipes have no water to spare';
  }
}

const tiles = (n: number): string => `${formatCount(n)} ${n === 1 ? 'tile' : 'tiles'}`;

/** A power or water reason with its cause in the networks: "No power for its stage: …", "Stage 2 needs water: …". */
function networkReason(b: Blocker, resource: 'power' | 'water'): string | null {
  if (!b.network) return null;
  const lead = b.decline ? `No ${resource} for its stage` : `${capital(goal(b.stage))} needs ${resource}`;
  return `${lead}: ${networkCauseText(b.network)}`;
}

const reasons: Texts = {
  no_zone: () => 'Not zoned: zone it for homes, shops or industry',
  on_road: () => 'A road: buildings grow on the zoned lots beside it',
  occupied: () => 'Something already stands here',
  no_road_access: (b) =>
    b.decline ? `Lost its road: none to the highway within ${RADIUS} tiles` : `No road to the highway within ${RADIUS} tiles`,
  road_not_connected: (b) =>
    b.decline ? 'Its road is cut off from the highway' : 'The road nearby is not connected to the highway',
  zone_demand_negative: (b, noun) =>
    (b.decline
      ? `Demand for ${noun} is ${formatSigned(v(b))}: below ${formatSigned(req(b))} buildings get abandoned`
      : `No demand for ${noun} (${formatSigned(v(b))})`) + noPower(b),
  low_demand: (b) => `Demand ${formatSigned(v(b))} / ${formatSigned(req(b))} needed for ${goal(b.stage)}${noPower(b)}`,
  no_power: (b) => networkReason(b, 'power') ?? `${b.decline ? 'No power for its stage' : `${capital(goal(b.stage))} needs power`}: no working power plant in its grid`,
  power_shortage: (b) =>
    b.value === undefined && b.network
      ? networkReason(b, 'power')!
      : b.value !== undefined
      ? `Spare power ${formatAmount(v(b))} / ${formatAmount(req(b))} MWh needed for ${goal(b.stage)}`
      : b.decline
        ? 'Dark this month: its grid is short and a rolling blackout cut it off'
        : `${capital(goal(b.stage))} needs power: its grid has none to spare`,
  no_water: (b) =>
    networkReason(b, 'water') ??
    `${b.decline ? 'No water for its stage' : `${capital(goal(b.stage))} needs water`}: no pipe from a working water pump within ${BALANCE.networks.pipe.reach} tiles (pumps need power)`,
  water_shortage: (b) =>
    b.value === undefined && b.network
      ? networkReason(b, 'water')!
      : b.value !== undefined
      ? `Spare water ${formatAmount(v(b))} / ${formatAmount(req(b))} m³ needed for ${goal(b.stage)}`
      : b.decline
        ? 'Not served: the water pumps are at capacity'
        : `${capital(goal(b.stage))} needs water: the pumps are at capacity`,
  // Floor, so 39.75 does not read as "40 / 40".
  low_desirability: (b) => `Desirability ${formatCount(Math.floor(v(b)))} / ${formatCount(req(b))} needed for ${goal(b.stage)}`,
  stage_threshold: (b) => `${capital(goal(b.stage))} opens at ${formatCount(req(b))} of its kind in the city: now ${formatCount(Math.floor(v(b)))}`,
  stage_share: (b) => `Enough of ${goal(b.stage)} for now: ${formatCount(Math.round(v(b)))}% of its kind, the target is ${formatCount(Math.round(req(b)))}%`,
  too_empty: (b) =>
    `Under ${Math.round(OCC.minShare * 100)}% full: desirability ${formatCount(Math.floor(v(b)))} of the ${formatCount(req(b))} its occupants need — poorer ones move in or it is abandoned`,
  under_construction: (b) => `Under construction: ready in ${days(v(b))}`,
  abandoned: (b, noun) => `Abandoned: occupants come back when ${noun} of its kind are wanted (demand now ${formatSigned(v(b))}); else it is torn down`,
  max_level: () => 'Fully grown: the largest building there is',
  no_lot: (b) =>
    b.stage === undefined
      ? 'No room for a lot: a building needs free tiles of its zone with a road along one side'
      : `No room to grow: ${goal(b.stage)} needs a larger lot — free tiles or lower buildings of its zone beside it, a road along the front`,
  too_steep: (b) => `Too steep: its lot rises ${formatCount(v(b))} m, which allows stage ${formatCount(req(b))} at most`,
  density_limit: (b) => {
    const now = `${capital(densityName(v(b)))} density`;
    const need = req(b) >= DensityCode.high ? 'high density' : `${densityName(req(b))} or high density`;
    return `${now}: ${goal(b.stage)} needs ${need}`;
  },
};

/** "stage 2" for a step of the checklist. */
const stepGoal = (step: GrowthStep): string => (step === 'lot' ? 'a building' : goal(step));

/** A met condition: what it is, with its numbers. */
const met: { [K in GrowthCheckCode]: (c: GrowthCheck, step: GrowthStep, noun: string) => string } = {
  road: () => 'Road to the highway',
  power: () => 'Power',
  water: () => 'Water',
  density: (c, step) => `${capital(densityName(c.value ?? 0))} density allows ${stepGoal(step)}`,
  slope: (c) => `Lot level enough: it rises ${formatCount(c.value ?? 0)} m`,
  lot: (_c, step) => (step === 'lot' ? 'Room for a lot by a road' : 'Room to grow on its lot'),
  demand: (c, step, noun) => `Demand for ${noun} ${formatSigned(c.value ?? 0)} (${need(c, step)})`,
  // Floor, so 39.75 does not read as enough for 40.
  desirability: (c) => `Desirability ${formatCount(Math.floor(c.value ?? 0))} (needs ${formatCount(c.required ?? 0)})`,
  stage: (c, step) => `${capital(stepGoal(step))} open: ${formatCount(Math.floor(c.value ?? 0))} of its kind (needs ${formatCount(c.required ?? 0)})`,
};

/** What a demand condition needs: more than the bound for a first building, at least it for a step up. */
const need = (c: GrowthCheck, step: GrowthStep): string =>
  `needs ${step === 'lot' ? 'above ' : ''}${formatSigned(c.required ?? 0)}`;

/** An unmet condition: what is wrong, from its reason. */
function unmet(c: GrowthCheck, step: GrowthStep, noun: string): string {
  const b = c.blocker!;
  switch (b.code) {
    case 'no_lot':
      return step === 'lot' ? 'No room for a lot: too few free tiles of its zone at a road' : 'No room to grow: no larger lot of its zone around it at a road';
    case 'too_steep':
      return `Too steep: its lot rises ${formatCount(v(b))} m (stage ${formatCount(req(b))} at most)`;
    case 'no_power':
      return b.network ? `No power: ${networkCauseText(b.network)}` : 'No power: no working power plant in its grid (connect one with a power line)';
    case 'power_shortage':
      return b.value !== undefined
        ? `Not enough spare power: ${formatAmount(v(b))} of ${formatAmount(req(b))} MWh needed`
        : b.network
          ? `No power: ${networkCauseText(b.network)}`
          : 'No power: the plants are short (none to spare, or a rolling blackout)';
    case 'no_water':
      return b.network
        ? `No water: ${networkCauseText(b.network)}`
        : `No water: no pipe from a working water pump within ${BALANCE.networks.pipe.reach} tiles (pumps need power)`;
    case 'water_shortage':
      return b.value !== undefined
        ? `Not enough spare water: ${formatAmount(v(b))} of ${formatAmount(req(b))} m³ needed`
        : b.network
          ? `No water: ${networkCauseText(b.network)}`
          : 'No water: the pumps are at capacity';
    case 'low_demand':
      return `Demand for ${noun} ${formatSigned(v(b))} (${need(c, step)})${noPower(b)}`;
    case 'zone_demand_negative':
      return `No demand for ${noun}: ${formatSigned(v(b))} (${need(c, step)})${noPower(b)}`;
    case 'low_desirability':
      return `Desirability ${formatCount(Math.floor(v(b)))} (needs ${formatCount(req(b))})`;
    case 'stage_threshold':
      return `Not open yet: ${formatCount(Math.floor(v(b)))} of its kind in the city, ${goal(b.stage)} needs ${formatCount(req(b))}`;
    case 'stage_share':
      return `Enough of ${goal(b.stage)}: ${formatCount(Math.round(v(b)))}% of its kind (target ${formatCount(Math.round(req(b)))}%)`;
    default:
      // Road (with the refinement) and density read as their reasons do.
      return reasons[b.code](b, noun);
  }
}

const drags: Record<DesirabilityDrag, string> = {
  air: 'air pollution',
  crime: 'crime',
  garbage: 'street waste',
  landfill: 'a landfill nearby',
  noise: 'highway noise',
  health: 'poor health',
  education: 'low education',
};

const overlayNames: Record<OverlayKind, string> = {
  access: 'Road access',
  power: 'Power',
  water: 'Water',
  underground: 'Underground',
  pollution: 'Pollution',
  desirability: 'Desirability',
  density: 'Density',
  ...mapTexts.names,
};

const overlayHints: Record<OverlayKind, string> = {
  access: `Lots grow within ${RADIUS} tiles of a road that leads to the highway`,
  power: `Power reaches ${BALANCE.networks.powerLine.reach} tiles from a plant, a power line, a building or a zone; roads carry none. No lot is built without it`,
  water: `Homes and shops need water from stage 4, industry from stage 2, farms never. Pipes water ${BALANCE.networks.pipe.reach} tiles around them; pumps need power`,
  underground: `The pipes under the city and the tiles they water (${BALANCE.networks.pipe.reach} around them). Short of water, the farthest go dry first`,
  pollution: 'Power plants, industry and waste plants pollute the air; parks and trees clean it; homes nearby lose desirability',
  desirability: `Buildings need ${OCC.threshold} to appear and grow; they are full from ${OCC.full}, under ${OCC.threshold} they empty`,
  density: `Low allows stages 1–${BANDS.R.low[1]} (industry: farms), medium up to ${BANDS.R.medium[1]}, high up to ${BANDS.R.high[1]}; the tint is the zone colour, stronger when denser`,
  ...mapTexts.hints,
};

const categories: Record<'access' | 'power' | 'water', Record<OverlayCategory, string>> = {
  access: { good: 'Road access', partial: 'Road not connected to the highway', bad: 'No road in reach' },
  power: { good: 'Powered', partial: 'In reach of a plant, but no power to spare', bad: 'No working power plant in reach' },
  water: { good: 'Water', partial: 'Piped, but no water for it (short, or no working pump)', bad: `No pipe within ${BALANCE.networks.pipe.reach} tiles` },
};

/** The Underground view's legend (P4-02). */
const undergroundLabels: Readonly<Partial<Record<LegendItem['key'], string>>> = {
  pipe: 'Water pipe',
  pipe_broken: 'Broken pipe',
  good: 'Watered',
  partial: 'Piped, but no water: short or no working pump',
};

const densityLabels: Record<DensityLevel, string> = {
  low: `Low: up to stage ${BANDS.R.low[1]}, farms`,
  medium: `Medium: up to stage ${BANDS.R.medium[1]}`,
  high: `High: up to stage ${BANDS.R.high[1]}`,
  landfill: 'Landfill',
};


export const growthTexts = {
  title: "Why isn't it growing?",
  ok: 'Growing normally',
  reason: (b: Blocker, zone: ZoneKey | null): string => reasons[b.code](b, zone ? zoneNouns[zone] : 'this zone'),
  declining: 'Declining',
  /** The building fails its stage: what happens after `troubleMonthsLimit` months in a row. */
  decline: (monthsLeft: number, abandon: boolean): string =>
    `${abandon ? 'abandoned' : 'drops a stage'} in ${months(monthsLeft)} unless fixed`,
  drags: (list: readonly { term: DesirabilityDrag; value: number }[]): string =>
    `Pulled down by ${list.map((d) => `${drags[d.term]} ${formatSigned(d.value)}`).join(', ')}`,
  next: (step: GrowthStep): string =>
    step === 'lot' ? 'Ready for a building' : `Ready for stage ${step}`,
  chance: (p: number): string => `~${Math.max(1, Math.round(p * 100))}% chance each month`,
  /** Heading of the checklist: every condition is needed, not one of them. */
  needs: (step: GrowthStep): string => `${capital(stepGoal(step))} needs all of these`,
  /** The folded checklist of a tile that meets every condition of its next step (UX review Medium 7). */
  allMet: (step: GrowthStep, count: number): string => `${capital(stepGoal(step))}: all ${formatCount(count)} conditions met`,
  /** Unmet conditions of the checklist. */
  missing: (n: number): string => `${formatCount(n)} missing`,
  /** One line of the checklist: a met condition with its numbers, or what is wrong. */
  check: (c: GrowthCheck, step: GrowthStep, zone: ZoneKey | null): string =>
    (c.blocker ? unmet : met[c.code])(c, step, zone ? zoneNouns[zone] : 'this zone'),
  metLabel: 'Met',
  unmetLabel: 'Not met',
};

export const overlayTexts = {
  title: 'Overlays',
  group: 'Map overlays (O)',
  names: overlayNames,
  hints: overlayHints,
  /** Labels of the legend items of a mode (categories, density levels, map keys); `null` for pure gradients. */
  categoryLabels: (mode: OverlayKind): Readonly<Partial<Record<LegendItem['key'], string>>> | null =>
    mode === 'access' || mode === 'power' || mode === 'water'
      ? categories[mode]
      : mode === 'underground'
        ? undergroundLabels
        : mode === 'density'
          ? densityLabels
          : isDataMode(mode)
            ? mapTexts.labels(mode)
            : null,
  /** Title (with the unit) and end words of every legend scale. */
  scales: mapTexts.scales,
  hotkey: 'O',
  cycleHint: 'O switches overlays',
  close: 'Hide the overlay',
  /** The Maps button of a short window (UX review Medium 7): the fourteen maps open in a popover. */
  menu: 'Maps',
  menuLabel: (shown: string | null): string => (shown === null ? 'Maps' : `Maps: ${shown}`),
  menuHint: 'Click for all fourteen maps; O cycles them',
};
