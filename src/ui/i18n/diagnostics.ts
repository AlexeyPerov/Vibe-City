// Diagnostics texts (P2-11, GAME_DESIGN proto-2 §7): the P2-11 maps and their legends, the inspector's
// services, indicators, street waste, facilities, parks, landfills and desirability breakdown, the city
// summary and the alerts about changes of the city. Numbers of the rules come from BALANCE, the figures
// themselves from the snapshot: nothing here computes a game number.

import { BALANCE } from '../../core/config/balance.ts';
import type { BuildTarget, CityProblem, ProblemAction, StoppedReason } from '../../core/contracts.ts';
import type {
  BacklogView,
  BuildingService,
  CrimeBreakdown,
  DensityLimit,
  FlammabilityBreakdown,
  LandfillDiagnostics,
  ParkDiagnostics,
  ShortageView,
} from '../../core/sim/diagnostics.ts';
import type { DesirabilityTerms } from '../../core/sim/fields.ts';
import type { Hotspot } from '../../core/sim/fires.ts';
import type { MapKind, MapView } from '../../core/sim/maps.ts';
import type { NotificationParams } from '../../core/sim/notifications.ts';
import type { BuildingKind, Department, ServiceKind } from '../../core/types.ts';
import { ALERT_RULES, type AlertKey } from '../../game/city-alerts.ts';
import type { MapLegendKey, ScaleKey } from '../../render/overlay-modes.ts';
import { formatAmount, formatCount, formatMoney, formatShare, formatSigned } from '../format.ts';
import type { FixMetric } from '../issue-fix.ts';
import { byKind, kindWithArticle } from './kinds.ts';
import type { NotificationText } from './notifications.ts';

const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;
const months = (n: number): string => plural(n, 'month', 'months');
const FREE = BALANCE.waste.street.freePerBuilding;
const CAP = BALANCE.parks.cap;
const RAMP = BALANCE.desirability.shortageRamp;
/** The most of crime police prevents (BALANCE §18: 50 %). */
const SUPPRESSION_MAX = BALANCE.crime.suppression.max;
/** The most of fires a station puts out (AP-10: 95 %). */
const EXTINGUISH_MAX = BALANCE.fire.extinguish.max;
/** Crime / fire risk level the risk alert counts from. */
const ALERT_LEVEL = ALERT_RULES.risk.level;

const serviceNames: Record<ServiceKind, string> = { police: 'Police', fire: 'Fire protection', education: 'Schools', health: 'Health care' };
const serviceBuilding: Record<ServiceKind, [string, string]> = {
  police: ['police station', 'police stations'],
  fire: ['fire station', 'fire stations'],
  education: ['school', 'schools'],
  health: ['clinic', 'clinics'],
};
/** What a service's demand counts (police and fire: the strength of their field, no places since P3-05, P3-06). */
const serviceUnits: Record<ServiceKind, string> = { police: 'strength', fire: 'strength', education: 'pupils', health: 'patients' };
const departmentNames: Record<Department, string> = { police: 'Police', fire: 'Fire', education: 'Education', health: 'Health', parks: 'Parks', waste: 'Waste', power: 'Power', water: 'Water' };

const kindNames: Record<BuildingKind, string> = {
  R: 'a home',
  C: 'a shop',
  I: 'a factory',
  ...byKind(kindWithArticle),
};

// ---------------------------------------------------------------- maps

const mapNames: Record<MapKind, string> = {
  parks: 'Parks',
  police: 'Police and crime',
  fire: 'Fire protection and risk',
  education: 'Schools and education',
  health: 'Clinics and health',
  waste: 'Waste',
  water_pollution: 'Water pollution',
};

const mapHints: Record<MapKind, string> = {
  parks: `Working parks lift homes and shops nearby, all together at most +${CAP.R} on homes and +${CAP.C} on shops; industry gets none`,
  police: `Coverage: the strength of the police field (at ${BALANCE.crime.suppression.full}+ it prevents the most, half of crime). Result: crime 0–100, bred by homes`,
  fire: `Coverage: the strength of the fire field (${BALANCE.fire.covered} at a station's edge; from ${BALANCE.fire.extinguish.full} it puts out ${Math.round(BALANCE.fire.extinguish.max * 100)}% of fires). Result: fire risk 0–100 — flammability left unprotected (no water and street waste raise it)`,
  education: `Coverage: who has a school place. Result: education 0–100 of homes (new homes start at ${BALANCE.social.neutral.education})`,
  health: `Coverage: who a clinic or medical center treats. Result: health 0–100 of homes (new homes start at ${BALANCE.social.neutral.health})`,
  waste: `Street waste above ${FREE} units a building lowers the desirability of its own lot and the health of its people; landfills by fill`,
  water_pollution: `Power plants and industry foul the ground water; homes on it lose health, and a pump or tower over more than ${BALANCE.waterPollution.pumpStopsAbove} stops. A water treatment plant cleans it far around`,
};

const facilityWords: Record<MapKind, string> = {
  parks: 'Park or plaza',
  police: 'Police station',
  fire: 'Fire station',
  education: 'School',
  health: 'Clinic',
  waste: 'Recycling center or waste-to-energy plant',
  water_pollution: 'Water pump, tower or treatment plant',
};

const coverageLabels: Record<Exclude<MapLegendKey, 'facility' | 'facility_down' | 'clean'>, string> = {
  served: 'Served in full',
  over_capacity: 'In reach, but no places left',
  out_of_range: 'Out of reach of any',
  not_working: 'Only stopped ones in reach',
  no_road: 'No road to the highway',
  reached: 'Needs none, in reach (helps)',
  hotspot: `Fire hotspot: ${Math.round(BALANCE.fire.hotspot.chance[0] * 100)}–${Math.round(BALANCE.fire.hotspot.chance.at(-1)! * 100)}% chance of a fire a month`,
};

/** One scale of a legend: its title with the unit and the words at both ends. */
export interface ScaleText {
  title: string;
  ends: readonly [string, string];
}

const scales: Record<ScaleKey, ScaleText> = {
  pollution: { title: 'Air pollution (a coal plant 200)', ends: ['Clean', 'Heavy'] },
  desirability: { title: 'Desirability, 0–100', ends: ['Low', 'High'] },
  parks: { title: `Park lift, desirability points (homes max +${CAP.R}, shops +${CAP.C})`, ends: ['None', 'Most'] },
  crime: { title: 'Crime, 0–100', ends: ['Safe', 'High'] },
  police: { title: `Police strength (full effect from ${BALANCE.crime.suppression.full})`, ends: ['Weak', 'Full'] },
  fireStrength: { title: `Fire strength (cover from ${BALANCE.fire.covered}, full from ${BALANCE.fire.extinguish.full})`, ends: ['Weak', 'Full'] },
  flammability: { title: `Flammability, of ${BALANCE.fire.max} (hot from ${BALANCE.fire.hotspot.threshold})`, ends: ['Hardly burns', 'Burns easily'] },
  fire: { title: 'Fire risk, 0–100', ends: ['Low', 'High'] },
  education: { title: `Education, 0–100 (new homes ${BALANCE.social.neutral.education})`, ends: ['Low', 'High'] },
  health: { title: `Health, 0–100 (new homes ${BALANCE.social.neutral.health})`, ends: ['Poor', 'Good'] },
  waste: { title: `Street waste, units above ${FREE}`, ends: ['A little', 'Full penalty'] },
  landfill: { title: 'Landfill fill, %', ends: ['Empty', 'Full'] },
  waterPollution: { title: `Water pollution (a pump stops above ${BALANCE.waterPollution.pumpStopsAbove})`, ends: ['Cleaned', 'Pumps stop'] },
};

export const mapTexts = {
  names: mapNames,
  hints: mapHints,
  scales,
  /** Legend labels of the map keys for `kind`. */
  labels: (kind: MapKind): Record<MapLegendKey, string> => ({
    ...coverageLabels,
    facility: `${facilityWords[kind]}: working`,
    facility_down: `${facilityWords[kind]}: stopped or being built`,
    clean: `Collected (${FREE} units or less)`,
  }),
  views: { coverage: 'Coverage', hazard: 'Hazard', result: 'Result' } as Record<MapView, string>,
  viewGroup: 'What the map shows',
  viewHints: {
    coverage: 'What each building really gets: places run out, so being in range is not being served',
    hazard: `How easily each building burns; ${BALANCE.fire.hotspot.tiles[0]}+ tiles of hot buildings within ${BALANCE.fire.hotspot.radius} tiles make a hotspot that may catch fire any month`,
    result: 'The value the service moves, per building',
  } as Record<MapView, string>,
  /** The hint of a view of map `kind`: police and fire coverage is a field of strength, not places (P3-05, P3-06). */
  viewHint: (kind: MapKind, view: MapView): string =>
    kind === 'police' && view === 'coverage'
      ? `Strength of the police field: stations add up, each fading out at its radius; from ${BALANCE.crime.suppression.full} it prevents half of crime`
      : kind === 'fire' && view === 'coverage'
        ? `Strength of the fire field: stations add up, each falling to ${BALANCE.fire.covered} at its radius; beyond it a fire burns the building out`
        : mapTexts.viewHints[view],
  resultNames: { police: 'Crime', fire: 'Fire risk', education: 'Education', health: 'Health' } as Record<ServiceKind, string>,
};

// ---------------------------------------------------------------- inspector

const termNames: Record<Exclude<keyof DesirabilityTerms, 'weights' | 'total'>, string> = {
  base: 'Base',
  air: 'Air pollution',
  crime: 'Crime',
  garbage: 'Street waste here',
  health: 'Health of the district',
  education: 'Education of the district',
  parks: 'Parks',
  noise: 'Highway noise',
  customers: 'Customers nearby',
  logistics: 'Near the highway',
  landfill: `Landfill within ${BALANCE.sanitation.landfill.nimby.radius} tiles`,
};
/** Terms shown in the breakdown, in this order. */
export const BREAKDOWN_TERMS = Object.keys(termNames) as (keyof typeof termNames)[];
/** Terms the service shortage factor scales (when negative). */
export const SCALED_TERMS: readonly (keyof typeof termNames)[] = ['health', 'education', 'crime'];

const stopReasons: Record<StoppedReason, string> = {
  no_road: 'no road to the highway within reach',
  no_power: `no power — its grid needs a working power plant with power to spare (a power line within ${BALANCE.networks.powerLine.reach} tiles connects one)`,
  no_water: `no water — it needs a pipe within ${BALANCE.networks.pipe.reach} tiles from a working water pump`,
  unfunded: 'its department is funded at 0%',
  worn_out: 'it reached the end of its life — bulldoze it and build a new one',
  polluted: `the water under it is polluted above ${BALANCE.waterPollution.pumpStopsAbove} — move it away from plants and industry or build a water treatment plant`,
};

/** Police strength as a whole number ("strength 142"). */
const strengthText = (strength: number): string => formatCount(Math.round(strength));

function serviceLine(s: BuildingService): string {
  const [one] = serviceBuilding[s.service];
  const unit = serviceUnits[s.service];
  if (s.service === 'police') {
    // A field without places (P3-05): its strength here and the share of crime it prevents.
    if (s.gap === 'none') return `Strength ${strengthText(s.strength ?? 0)}: prevents ${Math.round(s.coverage * SUPPRESSION_MAX * 100)}% of crime`;
    return s.gap === 'not_working' ? `No police here: the ${one} in reach does not work` : `No police here: no ${one} within reach`;
  }
  if (s.service === 'fire') {
    // A field without places (P3-06): its strength here and the share of fires it puts out.
    if (s.gap === 'none') return `Strength ${strengthText(s.strength ?? 0)}: puts out ${Math.round(s.coverage * EXTINGUISH_MAX * 100)}% of fires`;
    return s.gap === 'not_working' ? `No fire cover: the ${one} in reach does not work` : `No fire cover: a fire here burns it out`;
  }
  switch (s.gap) {
    case 'not_needed':
      return s.reached ? `Needs none; a working ${one} reaches it` : `Needs none; no working ${one} reaches it`;
    case 'none':
      return `All ${formatCount(s.demand)} ${unit} served`;
    case 'over_capacity':
      return `${formatCount(s.served)} of ${formatCount(s.demand)} ${unit}: the ${one} in reach has no places left`;
    case 'out_of_range':
      return `Not served: no ${one} within reach`;
    case 'not_working':
      return `Not served: the ${one} in reach does not work`;
    case 'no_road':
      return 'Not served: no road to the highway';
  }
}

/** One row of a breakdown in the inspector: a term, its value as shown, and whether it raises or lowers the result. */
export interface BreakdownRow {
  key: string;
  label: string;
  value: string;
  tone: 'up' | 'down' | 'plain';
}

const one = (v: number): string => v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const factor = (v: number): string => `×${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/** Crime terms (P3-14): for a home what it breeds, for a workplace its district; then what the police prevent. */
function crimeRows(c: CrimeBreakdown): BreakdownRow[] {
  const rows: BreakdownRow[] = [];
  if (c.source === 'home') {
    rows.push({ key: 'criminality', label: `Criminality at education ${formatCount(c.education ?? 0)}`, value: `${one(c.criminality ?? 0)}%`, tone: 'up' });
    if ((c.unemployment ?? 0) >= 0.05) rows.push({ key: 'unemployment', label: 'Unemployment in the city', value: `+${one(c.unemployment ?? 0)}%`, tone: 'up' });
    if (Math.abs(c.ordinance - 1) > 1e-9) rows.push({ key: 'ordinance', label: 'Ordinances', value: factor(c.ordinance), tone: c.ordinance < 1 ? 'down' : 'up' });
    rows.push({ key: 'raw', label: `Before the police (${BALANCE.crime.fullScale}% = 100)`, value: one(c.raw), tone: 'plain' });
  } else {
    rows.push({ key: 'raw', label: `Homes within ${BALANCE.crime.district} tiles, before the police`, value: one(c.raw), tone: 'up' });
  }
  rows.push(
    c.strength > 0
      ? { key: 'police', label: `Police strength ${strengthText(c.strength)}`, value: `−${Math.round(c.prevented * 100)}%`, tone: 'down' }
      : { key: 'police', label: 'No police strength here', value: 'none', tone: 'plain' },
  );
  return rows;
}

/** Flammability terms (P3-14): the building's own, street waste, water, abandonment, ordinances. */
function fireRows(f: FlammabilityBreakdown): BreakdownRow[] {
  const F = BALANCE.fire;
  const rows: BreakdownRow[] = [{ key: 'base', label: 'Its kind and stage', value: formatCount(f.base), tone: 'plain' }];
  if (f.waste >= 0.5) rows.push({ key: 'waste', label: 'Street waste', value: `+${formatCount(Math.round(f.waste))}`, tone: 'up' });
  if (f.noWater) rows.push({ key: 'water', label: 'No water', value: factor(F.noWater), tone: 'up' });
  if (f.abandoned) rows.push({ key: 'abandoned', label: 'Abandoned', value: factor(F.abandoned), tone: 'up' });
  if (Math.abs(f.ordinance - 1) > 1e-9) rows.push({ key: 'ordinance', label: 'Ordinances', value: factor(f.ordinance), tone: f.ordinance < 1 ? 'down' : 'up' });
  return rows;
}

export const inspectorTexts = {
  /** "Why this crime?" (P3-14). */
  crimeToggle: (open: boolean): string => (open ? 'Hide where it comes from' : 'Why this crime?'),
  crimeRows,
  crimeTotal: 'Crime now',
  crimeNote: (c: CrimeBreakdown): string =>
    c.strength > 0
      ? `Police prevent up to ${Math.round(SUPPRESSION_MAX * 100)}% of crime, the most from strength ${BALANCE.crime.suppression.full}; jobs and schools lower what homes breed.`
      : `No police station reaches it: build one within reach. Jobs and schools lower what homes breed.`,
  /** "Why this flammability?" (P3-14). */
  fireToggle: (open: boolean): string => (open ? 'Hide where it comes from' : 'Why this flammability?'),
  fireRows,
  fireTotal: `Flammability, of ${BALANCE.fire.max}`,
  fireNote: (f: FlammabilityBreakdown): string =>
    f.strength > 0
      ? `Fire strength ${strengthText(f.strength)} here puts out ${Math.round(f.putOut * 100)}% of fires. From ${BALANCE.fire.hotspot.threshold} a building counts towards a hotspot.`
      : `No fire station reaches it: a fire here burns it out. From ${BALANCE.fire.hotspot.threshold} a building counts towards a hotspot.`,

  density: 'Density',
  densityValue: (d: DensityLimit): string =>
    d.density === 'none'
      ? 'None'
      : `${d.density.charAt(0).toUpperCase()}${d.density.slice(1)}: up to stage ${d.maxStage}${d.merge ? ', 2×2 merges' : ''}`,
  densityAbove: 'Above its density: keeps its stage, grows no further',
  services: 'Services',
  serviceNames,
  serviceLine,
  serviceGood: (s: BuildingService): boolean => s.gap === 'none' || (s.gap === 'not_needed' && s.reached),
  /** Under the services while a missing one costs nothing (below the penalty ramp). */
  servicesLater: (_s: ShortageView): string => `No penalty yet: services start to count from ${formatCount(RAMP.from)} residents (fires break out at any size)`,
  indicators: 'Indicators',
  crime: 'Crime',
  fireRisk: 'Fire risk',
  /** Flammability 0–255 (P3-06). */
  flammability: 'Flammability',
  flammabilityValue: (f: number): string => `${formatCount(f)} of ${BALANCE.fire.max}`,
  /** The fire hotspot a building lies in (P3-06): its flammable tiles and its fire chance a month. */
  hotspot: (h: Hotspot): string =>
    `In a fire hotspot: ${formatCount(h.tiles)} tiles of flammability ${BALANCE.fire.hotspot.threshold}+ within ${BALANCE.fire.hotspot.radius}, a fire there ${Math.round(h.chance * 100)}% a month`,
  /** Under the hotspot line (P3-14): whether a fire station would put its fire out. */
  hotspotCover: (strength: number): string =>
    strength > 0 ? 'A fire station reaches it: most fires here are put out' : 'No fire station reaches it: a fire here burns it out — build one nearby',
  education: 'Education',
  health: 'Health',
  /** "52 → 85": now and where the monthly step takes it. */
  towards: (value: number, target: number): string => (value === target ? `${value}` : `${value} → ${target}`),
  towardsHint: 'Now → where it moves a little each month with the services it gets',
  /**
   * The inspector's folding sections (UX review Medium 7) and what a folded one still says: services
   * short of what the building needs, the indicators, the land under it.
   */
  sections: { services: 'Services', indicators: 'Indicators', land: 'Power, water and land' } as const,
  servicesSummary: (short: number, total: number): string =>
    short === 0 ? (total === 0 ? 'None needed' : 'All served') : `${formatCount(short)} of ${formatCount(total)} short`,
  indicatorsSummary: (crime: number | null, fireRisk: number | null): string =>
    [crime === null ? '' : `crime ${crime}`, fireRisk === null ? '' : `fire risk ${fireRisk}`].filter(Boolean).join(' · ').replace(/^./, (c) => c.toUpperCase()),
  landSummary: (power: boolean, water: boolean, desirability: number): string =>
    power && water ? `Desirability ${desirability}` : !power && !water ? 'No power or water' : power ? 'No water' : 'No power',
  backlog: 'Street waste',
  backlogValue: (b: BacklogView): string => `${formatCount(b.units)} units (${FREE} harmless)`,
  backlogEffect: (b: BacklogView): string =>
    `${formatSigned(b.desirability)} desirability, ${formatSigned(b.health)} health, +${formatCount(b.fireRisk)} fire risk`,
  backlogUnreachable: 'Not collected: no road to the highway',
  pile: (units: number): string => `Street pile: ${formatCount(units)} units waiting to be collected`,

  // Civic buildings.
  status: 'Status',
  statusText: (status: string, department: Department | null): string =>
    status === 'working'
      ? 'Working'
      : status === 'construction'
        ? 'Being built'
        : status === 'unfunded'
          ? `Not working: ${department ? departmentNames[department] : 'its'} funding is 0%`
          : `Not working: ${stopReasons[status as StoppedReason]}`,
  /** A working building whose department strikes (P3-14). */
  statusStrike: `On strike: working at ${Math.round(BALANCE.strikes.efficiency * 100)}%`,
  fix: (status: string): string | null =>
    status === 'no_road' ? 'Build a road to it'
    : status === 'no_power' ? 'Build a power plant'
    : status === 'no_water' ? 'Build a water pump'
    : status === 'unfunded' ? 'Raise its funding in the Budget'
    : null,
  funding: 'Funding',
  capacity: 'Capacity',
  capacityValue: (effective: number, nominal: number, unit: string): string =>
    effective === nominal ? `${formatCount(nominal)} ${unit}` : `${formatCount(effective)} of ${formatCount(nominal)} ${unit}`,
  serves: 'Serves',
  servesValue: (served: number, demand: number, unit: string): string => `${formatCount(served)} of ${formatCount(demand)} ${unit} needed in reach`,
  /** The rest of the need in reach that other buildings of the service take (so the numbers add up). */
  others: (n: number, unit: string, service: ServiceKind): string =>
    `${formatCount(n)} more ${unit} in reach are served by other ${serviceBuilding[service][1]}`,
  short: (n: number, unit: string): string => `${formatCount(n)} ${unit} in reach go unserved`,
  /** Raising funding is advice only below 100%. */
  overloaded: (funding: number): string =>
    funding < 100
      ? 'At its limit: people in reach go short. Raise funding or build another one nearby'
      : 'At its limit: people in reach go short. Build another one nearby',
  wasteOverloaded: 'Ran at its limit last month while waste stayed on the streets',
  reach: (radius: number): string => `Reach: ${radius} tiles`,
  /**
   * Schools and health (P3-07): the radius its buses or ambulances reach from its centre, and that it works
   * without a road, power and water.
   */
  placesRadius: (radius: number, service: ServiceKind): string =>
    `Takes ${service === 'education' ? 'pupils' : 'patients'} from homes within ${radius.toLocaleString('en-US', { maximumFractionDigits: 1 })} tiles of its centre (${service === 'education' ? 'buses' : 'ambulances'})`,
  grade: 'Grade',
  /** Its places for its users (P3-07): "4.2 of 5: 500 places for 595 pupils". */
  gradeValue: (grade: number, places: number, users: number, unit: string): string =>
    `${(Math.floor(grade * 10) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} of 5: ${formatCount(places)} places for ${formatCount(Math.round(users))} ${unit}`,
  /** Police and fire (P3-05, P3-06): the radius of its field, from the centre of the building. */
  fieldRadius: (radius: number, service: ServiceKind = 'police'): string =>
    service === 'fire'
      ? `Strength falls to a quarter at ${radius.toLocaleString('en-US', { maximumFractionDigits: 1 })} tiles from its centre; beyond, fires burn buildings out`
      : `Strength fades out at ${radius.toLocaleString('en-US', { maximumFractionDigits: 1 })} tiles from its centre`,
  /** What a building that works without them lacks (police, fire, schools and health work without a road, power and water; fire without a road at 80 %). */
  worksWithout: (shortages: readonly string[], service: ServiceKind | null = null): string =>
    `Works without ${shortages.map((x) => (x === 'no_road' ? 'a road' : x === 'no_power' ? 'power' : 'water')).join(' and ')}, but has none here${
      service === 'fire' && shortages.includes('no_road') ? `: without a road at ${Math.round(BALANCE.coverage.noRoad.fire * 100)}% strength and radius` : ''
    }`,
  wasteUnits: 'units a month',
  /** A recycling centre's capacity (P3-09): the residents it serves at waste funding. */
  recyclingUnits: 'residents',
  recyclingNote: `Takes ${Math.round(BALANCE.sanitation.recycling.share * 100)}% off the waste of the whole city while there are at most ${formatCount(
    BALANCE.sanitation.recycling.residents,
  )} residents a centre; with more, less in proportion`,
  /** The waste-to-energy plant (P3-09, AP-16): power this month from last month's burning. */
  power: 'Power',
  powerValue: (p: { output: number; most: number }): string =>
    p.output === 0
      ? `None this month: it gives ${formatCount(BALANCE.sanitation.burning.mwhPerUnit)} MWh for every unit it burnt last month`
      : `${formatCount(p.output)} of ${formatCount(p.most)} MWh this month, from the waste it burnt last month`,
  upkeep: (now: number, full: number): string => (now === full ? `${formatMoney(now)}/month` : `${formatMoney(now)}/month (${formatMoney(full)} at 100%)`),

  // Parks.
  park: 'Effect',
  parkWorking: (p: ParkDiagnostics): string =>
    p.lots === 0
      ? `No homes or shops within ${p.radius} tiles to lift`
      : `Adds up to +${p.ownMax.toFixed(1)} desirability to ${plural(p.lots, 'home or shop lot', 'home and shop lots')} within ${p.radius} tiles`,
  parkRule: (p: ParkDiagnostics): string => {
    const part = (who: string, e: { strength: number; radius: number }): string | null =>
      e.strength > 0 ? `${who} +${formatCount(e.strength)} fading out at ${formatCount(e.radius)} tiles` : null;
    const parts = [part('homes', p.res), part('shops', p.com)].filter((x): x is string => x !== null);
    const run = p.neglected ? ' (below 60% the parks look run down)' : '';
    return `${parts.length > 0 ? parts.join(', ') : 'Lifts nothing'} at 100% funding; now at ${p.funding}%${run}. Industry gets none`;
  },
  parkTerm: (p: ParkDiagnostics): string =>
    `There the parks term is +${p.termMean.toFixed(1)} on average: all parks together, at most +${p.cap.R} on homes and +${p.cap.C} on shops`,
  parkIdle: (status: string): string =>
    `Adds nothing now: ${status === 'construction' ? 'still being built' : status === 'unfunded' ? 'parks funding is 0%' : 'no road to the highway within reach'}`,
  parkLots: (n: number): string => `${plural(n, 'home or shop lot', 'home and shop lots')} in reach`,

  // Landfills.
  landfill: 'Landfill',
  holds: 'Holds',
  landfillHolds: (l: LandfillDiagnostics): string =>
    `${formatCount(l.stored)} of ${formatCount(l.capacity)} units (${formatShare(l.fill)})`,
  intake: 'Intake',
  intakeValue: (l: LandfillDiagnostics): string =>
    l.intakeStop === 'no_road' ? 'Takes nothing: no road to the highway'
    : l.intakeStop === 'unfunded' ? 'Takes nothing: waste funding is 0%'
    : l.intakeStop === 'full' ? 'Full: takes nothing more'
    : `Up to ${formatCount(l.intakeLimit)} units this month`,
  decay: 'Decomposes',
  /** P3-09: SC4's share with a ceiling, whether the tile takes waste or not. */
  decayValue: (l: LandfillDiagnostics): string =>
    `${formatCount(l.decay)} units next month: ${(l.decayPermille / 10).toLocaleString('en-US')}% of its contents, at most ${formatCount(l.decayMax)} a month`,
  dezone: 'Remove the zone',
  dezoneValue: (l: LandfillDiagnostics): string => {
    if (l.canDezone) return 'Empty: the zone can be removed with Dezone';
    const when =
      l.monthsToEmpty === null ? 'more than 100 years'
      : l.monthsToEmpty < 24 ? `~${months(l.monthsToEmpty)}`
      : `~${Math.round(l.monthsToEmpty / 12)} years`;
    return `Only once empty: after it stops taking waste (no road to it, or waste funding at 0%) it empties in ${when}`;
  },

  // Desirability breakdown.
  breakdown: 'Desirability breakdown',
  breakdownToggle: (open: boolean): string => (open ? 'Hide the breakdown' : 'Why this value?'),
  termNames,
  total: 'Now',
  layer: (layer: number, now: number): string =>
    layer === now ? 'Growth reads this value; it is updated at the end of each month' : `Growth reads ${layer} until the end of the month`,
  shortage: (s: ShortageView): string =>
    `Shortage penalties at ${formatShare(s.factor)}: ${formatShare(s.ramp)} by population (0 below ${formatCount(RAMP.from)}, full from ${formatCount(RAMP.to)})`,
  abandonedFire: 'Burnt out in a local fire',
  /** A ruin (P4-03, AP-30): no work, output or upkeep; it still conducts power. */
  ruinExploded: 'Ruin: exploded at the end of its life. Bulldoze it and build a new one',
  ruinSinkhole: 'Ruin: wrecked by a sinkhole. Bulldoze it and build a new one',
  wornOut: 'Worn out: it reached the end of its life and stopped. Bulldoze it and build a new one',
};

// ---------------------------------------------------------------- city summary

const buildTargets: Record<BuildTarget, string> = {
  ...byKind((kind) => `Build ${kindWithArticle(kind)}`),
  landfill: 'Zone a landfill',
  road: 'Build a road',
  density: 'Raise the density',
  power_line: 'Build a power line',
  pipe: 'Lay pipes',
};

const stoppedTitles: Record<StoppedReason, string> = {
  no_road: 'Civic buildings without a road',
  no_power: 'Civic buildings without power',
  no_water: 'Civic buildings without water',
  unfunded: 'Civic buildings unfunded',
  worn_out: 'Worn-out buildings',
  polluted: 'Pumps in polluted water',
};

/** "A power plant", "Water pumps", "Power plants and water pumps": what `utility_not_working` is about. */
function utilityNames(d: CityProblem['detail']): string {
  const plants = d.plants ?? 0;
  const pumps = d.pumps ?? 0;
  if (plants > 0 && pumps > 0) return 'Power plants and water pumps';
  if (plants > 0) return plants === 1 ? 'A power plant' : 'Power plants';
  return pumps === 1 ? 'A water pump' : 'Water pumps';
}

/** What the stopped utilities would give. */
function utilityResources(d: CityProblem['detail']): string {
  const plants = (d.plants ?? 0) > 0;
  const pumps = (d.pumps ?? 0) > 0;
  return plants && pumps ? 'power and water' : plants ? 'power' : 'water';
}

/** "1 power plant and 2 water pumps": the stopped utilities, counted. */
function utilityCount(d: CityProblem['detail']): string {
  const parts: string[] = [];
  if ((d.plants ?? 0) > 0) parts.push(plural(d.plants ?? 0, 'power plant', 'power plants'));
  if ((d.pumps ?? 0) > 0) parts.push(plural(d.pumps ?? 0, 'water pump', 'water pumps'));
  return parts.join(' and ') || 'utilities';
}

const unitOf = (what: 'power' | 'water'): string => (what === 'power' ? 'MWh' : 'm³');

/** `power_shortage` / `water_shortage`: who is without, who waits to grow, and the network's numbers. */
function shortageBody(p: CityProblem, what: 'power' | 'water'): string {
  const d = p.detail;
  const without = d.without ?? 0;
  const waiting = d.waiting ?? 0;
  const parts: string[] = [];
  if (without > 0) parts.push(`${plural(without, 'building has', 'buildings have')} no ${what} for ${without === 1 ? 'its' : 'their'} stage and will lose it`);
  if (waiting > 0) parts.push(`${plural(waiting, 'building', 'buildings')} would grow but wait for ${what}`);
  // Low or medium lots whose next stage lacks it too: the resource first, a denser zone after (P2-D51).
  const denser = d.denser ?? 0;
  if (denser > 0) parts.push(`${plural(denser, 'building needs', 'buildings need')} ${what} to grow, then denser zoning`);
  // Zoned lots get no building at all without power (P3-08).
  const lots = d.lots ?? 0;
  if (lots > 0) parts.push(`${plural(lots, 'zoned lot waits', 'zoned lots wait')} for ${what} to be built on at all`);
  const who = parts.length > 0 ? `${parts.join('; ')}.` : `Buildings lack ${what}.`;
  const producer = what === 'power' ? 'power plant' : 'water pump';
  const supply = d.supply ?? 0;
  // Power goes by grids (P4-01): a grid without a plant gets none whatever the city makes elsewhere.
  const network =
    supply === 0
      ? what === 'power'
        ? `There is no working ${producer} in their grid: draw a power line from a plant to them (roads carry no power), or build one.`
        : `No pipe from a working ${producer} waters them: lay pipes from a pump (it needs power) within ${BALANCE.networks.pipe.reach} tiles of them.`
      : `${what === 'power' ? 'Plants' : 'Pumps'} supply ${formatAmount(supply)} ${unitOf(what)} a month; buildings use ${formatAmount(d.demand ?? 0)}.` +
        (what === 'power'
          ? (d.blackout ?? 0) > 0
            ? ' A rolling blackout darkens another part of the short grid every month.'
            : (d.demand ?? 0) > supply
              ? ' Some grids have no working plant: connect them with a power line.'
              : ''
          : (d.demand ?? 0) > supply
            ? ' The farthest from the pipes go dry first.'
            : '');
  return `${who.charAt(0).toUpperCase()}${who.slice(1)} ${network}`;
}

/** Who strikes, as the strike notifications name them. */
const strikers: Record<ServiceKind, string> = { police: 'Police', fire: 'Firefighters', education: 'Teachers', health: 'Health workers' };

/** `department_strike`: what it costs, why it started and how long it may last. */
function strikeBody(p: CityProblem): string {
  const d = p.detail;
  const service = p.service ?? 'police';
  const [, many] = serviceBuilding[service];
  const left = (d.months ?? 0) > 0 ? ` for up to ${months(d.months ?? 0)} more` : '';
  const works = `Its ${plural(p.count, 'building works', 'buildings work')} at ${Math.round(BALANCE.strikes.efficiency * 100)}%${left}`;
  if (service === 'police' || service === 'fire') {
    const what = service === 'police' ? 'police strength' : 'fire cover';
    return `${works}: ${what} shrinks for ${formatCount(p.affected)} residents and jobs. The cause is funding at ${formatCount(d.funding ?? 0)}%: back to ${
      BALANCE.strikes.endFunding
    }% or more ends it sooner.`;
  }
  const grade = ((d.grade ?? 0) / 10).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${works}, with fewer places for ${formatCount(p.affected)} residents. The cause is too few places: the grade is ${grade} of 5; more ${many} or staff funding bring it to ${BALANCE.strikes.endGrade} and end it sooner.`;
}

/** Police and fire out of reach (P3-14): homes first — they breed crime, and their residents lose the most. */
function fieldGap(p: CityProblem): string {
  const homes = p.detail.homes ?? 0;
  const workplaces = p.count - homes;
  const parts: string[] = [];
  if (homes > 0) parts.push(`${plural(homes, 'home', 'homes')} (${plural(p.detail.residents ?? 0, 'resident', 'residents')})`);
  if (workplaces > 0) parts.push(plural(workplaces, 'workplace', 'workplaces'));
  const who = parts.join(' and ') || 'Nobody';
  const what = p.service === 'police' ? 'get no police strength: crime there is not held down' : 'get no fire cover: a fire there burns the building out';
  return `${who.charAt(0).toUpperCase()}${who.slice(1)} ${what}`;
}

/** Police and fire out of reach: the funding and a strike shrink every station's radius (P3-05, P3-14). */
function fieldFix(p: CityProblem): string {
  const funding = p.detail.funding ?? 100;
  const strike = (p.detail.strike ?? 0) > 0;
  if (strike) return `A strike and funding at ${formatCount(funding)}% shrink every station's reach: fund them first, or build one closer.`;
  if (funding < 100) return `Funding at ${formatCount(funding)}% shrinks every station's reach: raise it, or build one closer.`;
  return 'Build one closer.';
}

function problemTitle(p: CityProblem): string {
  const d = p.detail;
  switch (p.code) {
    case 'funds_negative':
      return 'The city is in debt';
    case 'forecast_deficit':
      return `Funds go below zero in ${months(d.month ?? 0)}`;
    case 'loan_unaffordable':
      return `Loan payments take funds below zero in ${months(d.month ?? 0)}`;
    case 'department_strike':
      return `${strikers[p.service ?? 'police']} on strike`;
    case 'fire_hotspot':
      return (p.amount ?? 0) > 1 ? 'Fire hotspots without fire cover' : 'Fire hotspot without fire cover';
    case 'service_over_capacity':
      return `${serviceNames[p.service ?? 'police']}: no places left`;
    case 'service_out_of_range':
      return `${serviceNames[p.service ?? 'police']}: out of reach`;
    case 'service_missing':
      return `${serviceNames[p.service ?? 'police']}: no ${serviceBuilding[p.service ?? 'police'][0]} yet`;
    case 'facility_not_working':
      return stoppedTitles[p.reason ?? 'no_road'];
    case 'no_road_access':
      return 'Buildings without a road';
    case 'power_shortage':
      return (d.blackout ?? 0) > 0 ? 'Rolling blackout' : (d.without ?? 0) > 0 ? 'Buildings without power' : 'Growth waits for power';
    case 'water_shortage':
      return (d.without ?? 0) > 0 ? 'Buildings without water' : 'Growth waits for water';
    case 'utility_not_working':
      return p.reason === 'unfunded' ? `${utilityNames(d)} at 0% funding`
        : p.reason === 'worn_out' ? `${utilityNames(d)} worn out`
        : p.reason === 'polluted' ? `${utilityNames(d)} in polluted water`
        : `${utilityNames(d)} without ${p.reason === 'no_power' ? 'power' : 'a road'}`;
    case 'waste_unfunded':
      return 'Waste not collected: no funding';
    case 'waste_no_handling':
      return 'Waste not collected: nowhere to take it';
    case 'waste_landfill_full':
      return 'Landfills are full';
    case 'waste_capacity':
      return (d.noRoad ?? 0) > 0 ? 'Waste collection falls short: landfill without a road' : 'Waste collection falls short';
    case 'landfill_filling':
      return (d.months ?? 0) > 0 ? `Landfills full in ~${months(d.months ?? 0)}` : 'Landfills are full';
    case 'density_limit':
      return 'Density holds growth back';
    // Proto-4 (P4-07): the causes in the networks.
    case 'no_power_reach':
      return 'Districts out of a power grid';
    case 'no_pipe_reach':
      return 'Buildings out of reach of the pipes';
    case 'water_radius_shrunk':
      return 'Water radius shrunk';
    case 'pump_polluted':
      return 'Pumps stopped by polluted water';
    case 'pipe_broken':
      return 'A broken pipe cuts the water off';
  }
}

function problemBody(p: CityProblem): string {
  const d = p.detail;
  // Police and fire problems count people (residents and jobs) the field does not reach: no places since P3-05, P3-06.
  const unit = p.service === 'police' || p.service === 'fire' ? 'people' : p.service ? serviceUnits[p.service] : '';
  const [one, many] = p.service ? serviceBuilding[p.service] : ['', ''];
  switch (p.code) {
    case 'funds_negative':
      return `Funds are ${formatMoney(d.funds ?? 0)}: nothing can be built. Raise taxes, cut funding or take the loan.`;
    case 'forecast_deficit':
      return `With today’s taxes, funding and buildings, funds reach ${formatMoney(d.funds ?? 0)} then. A forecast, not a promise.`;
    case 'loan_unaffordable':
      return `${plural(d.loans ?? 0, 'loan takes', 'loans take')} ${formatMoney(d.payment ?? 0)} this month; with today’s taxes and funding, funds reach ${formatMoney(
        d.funds ?? 0,
      )} then — without the payments they would not. Raise taxes or cut funding until the loans are paid off; a new loan only adds payments.`;
    case 'department_strike':
      return strikeBody(p);
    case 'fire_hotspot': {
      const more = (d.hotspots ?? 0) - p.amount;
      return `${plural(p.count, 'building', 'buildings')} in ${plural(p.amount, 'hotspot', 'hotspots')} of flammable buildings have no fire station in reach: a fire there (up to ${formatCount(
        d.chance ?? 0,
      )}% a month) burns the building out.${more > 0 ? ` ${plural(more, 'more hotspot is', 'more hotspots are')} in reach of a station.` : ''} Build a fire station by them.`;
    }
    case 'service_over_capacity':
      return `${formatCount(p.amount)} ${unit} go unserved within reach of a working ${one}: nearer buildings took all its places. ${
        p.actions.some((a) => a.kind === 'funding') ? `More funding or another ${one} adds places.` : `Funding is at 100%: another ${one} adds places.`
      }`;
    case 'service_out_of_range':
      if (p.service === 'police' || p.service === 'fire') return `${fieldGap(p)} — ${many} elsewhere do not reach them. ${fieldFix(p)}`;
      return `${formatCount(p.amount)} ${unit} have no ${one} within reach — ${many} elsewhere do not help them. Build one closer.`;
    case 'service_missing':
      if (p.service === 'police' || p.service === 'fire') return `${fieldGap(p)}, and the city has no ${one} yet. Build the first one among them.`;
      return `${formatCount(p.amount)} ${unit} need a ${one}, and the city has none yet. Build the first one among them.`;
    case 'facility_not_working':
      return `${plural(p.count, 'building does', 'buildings do')} not work: ${stopReasons[p.reason ?? 'no_road']}. Upkeep is still paid.`;
    case 'no_road_access':
      return 'No road to the highway within reach: no service reaches them and their waste is not collected.';
    case 'power_shortage':
      return shortageBody(p, 'power');
    case 'water_shortage':
      return shortageBody(p, 'water');
    case 'utility_not_working':
      return p.reason === 'unfunded'
        ? `${utilityCount(d)} ${p.count === 1 ? 'makes' : 'make'} nothing at 0% funding: a plant's output follows its funding up to 100%.`
        : `${utilityCount(d)} ${p.count === 1 ? 'does' : 'do'} not work: ${stopReasons[p.reason ?? 'no_road']}. Upkeep is still paid.`;
    case 'waste_unfunded':
      return 'Waste funding is 0%: landfills take nothing and plants stand still. Waste piles up by homes and shops.';
    case 'waste_no_handling':
      return 'There is no landfill and no working waste-to-energy plant: recycling only makes less waste. Zone a landfill of 2×2 tiles or more next to a road.';
    case 'waste_landfill_full':
      return `All ${plural(d.tiles ?? 0, 'landfill tile is', 'landfill tiles are')} full. Zone more landfill or burn waste.`;
    case 'waste_capacity': {
      const enough = (d.capacity ?? 0) >= (d.generation ?? 0);
      const flow = enough
        ? `The city can take ${formatCount(d.capacity ?? 0)} units a month of the ${formatCount(d.generation ?? 0)} it makes`
        : `The city can take ${formatCount(d.capacity ?? 0)} units a month but makes ${formatCount(d.generation ?? 0)}`;
      const noRoad = d.noRoad ?? 0;
      if (noRoad === 0) return enough ? `${flow}: the backlog shrinks slowly.` : `${flow}: more landfill intake, burning or recycling needed.`;
      // The tool tooltip and the tile inspector name this cause; so does the summary (P2-D43).
      const intake = d.noRoadIntake ?? 0;
      const gain = intake > 0 ? `: a road next to ${noRoad === 1 ? 'it' : 'them'} adds up to ${formatCount(intake)} a month` : '';
      return `${flow}. ${plural(noRoad, 'landfill tile has', 'landfill tiles have')} no road to the highway and ${noRoad === 1 ? 'takes' : 'take'} nothing${gain}.`;
    }
    case 'landfill_filling':
      return `${formatCount(p.amount)} units of room left at the current flow. Zone more before waste piles up on the streets.`;
    case 'no_power_reach':
      return `${plural(p.count, 'building has', 'buildings have')} no powered grid within ${BALANCE.networks.powerLine.reach} tiles: power travels through power lines, buildings and zones, never along roads.${
        (d.distance ?? 0) > 0 ? ` A power line of ${plural(d.distance ?? 0, 'tile', 'tiles')} closes the shortest gap (Show).` : ''
      }`;
    case 'no_pipe_reach':
      return `${plural(p.count, 'building has', 'buildings have')} no pipe within ${BALANCE.networks.pipe.reach} tiles${
        d.distance !== undefined ? ` (the nearest is ${plural(d.distance, 'tile', 'tiles')} away)` : ''
      }: water goes only through pipes. Lay pipes towards them.`;
    case 'water_radius_shrunk':
      return `The pumps cover ${formatCount(d.share ?? 0)}% of what their network uses: the radius shrinks and ${plural(p.count, 'building', 'buildings')} farthest from the pipes ${p.count === 1 ? 'goes' : 'go'} dry. Build another pump or tower on that network.`;
    case 'pump_polluted':
      return `The pumps of ${plural(p.count, "a building's", "these buildings'")} pipes stand in water polluted above ${BALANCE.waterPollution.pumpStopsAbove} and pump nothing. A water treatment plant cleans the water around it; or move the pumps away from plants and industry.`;
    case 'pipe_broken':
      return `A broken pipe cuts ${plural(p.count, 'building', 'buildings')} off from the pumps. Water funding above 90% repairs every broken pipe at the month's end; the pipe tool relays it now.`;
    case 'density_limit':
      return `${plural(d.low ?? 0, 'building', 'buildings')} on low and ${formatCount(d.medium ?? 0)} on medium density stand at the top stage they allow, with demand to grow and the power and water their next stage needs.`;
  }
}

function actionLabel(a: ProblemAction): string {
  if (a.kind === 'build') return buildTargets[a.target];
  if (a.kind === 'funding') return `${departmentNames[a.department]} funding`;
  return a.tab === 'forecast' ? 'Open the forecast' : a.tab === 'loan' ? 'Open the loans' : 'Open the budget';
}

export const problemTexts = {
  title: 'City issues',
  open: (count: number): string => (count > 0 ? `City issues (${formatCount(count)})` : 'City issues: none'),
  intro: 'Causes that hold the city back: the most urgent first, then the most people affected.',
  /** The group of service gaps that cost nothing yet (below the penalty ramp). */
  later: (n: number): string => `Not needed yet (${formatCount(n)})`,
  laterHint: (_s: ShortageView): string =>
    `Services start to count from ${formatCount(RAMP.from)} residents; until then a missing one costs no desirability — but fires break out at any size.`,
  cityWide: 'Whole city',
  districts: 'Districts',
  none: 'No problems right now: services, waste and money are in order.',
  problemTitle,
  problemBody,
  affected: (p: CityProblem): string =>
    p.code === 'department_strike'
      ? `${plural(p.count, 'building', 'buildings')} · ${formatCount(p.affected)} ${p.service === 'education' || p.service === 'health' ? 'residents' : 'residents and jobs'} served`
      : p.code === 'facility_not_working'
      ? `${plural(p.count, 'building', 'buildings')} · ${formatCount(p.affected)} residents and jobs left without service`
      : p.code === 'utility_not_working'
        ? `${plural(p.count, 'building', 'buildings')}${p.affected > 0 ? ` · ${formatCount(p.affected)} residents and jobs short of ${utilityResources(p.detail)}` : ''}`
        : p.code === 'landfill_filling'
          ? plural(p.count, 'landfill tile', 'landfill tiles')
          : `${formatCount(p.affected)} residents and jobs · ${plural(p.count, 'building', 'buildings')}`,
  shortage: (s: ShortageView): string | null =>
    s.factor >= 1 ? null : `Service shortage penalties now at ${formatShare(s.factor)}`,
  show: 'Show',
  showHint: 'Go to the worst place and inspect it',
  actionLabel,
  severities: { critical: 'Critical', warning: 'Warning', info: 'Note' } as Record<CityProblem['severity'], string>,
  close: 'Close city issues',
  // While the player acts on a build fix the list folds into a bar that follows the cause (UX review Low 1).
  fixing: 'Fixing',
  /** The list back from a fix: the cause it was for. */
  lastFix: 'Your last fix',
  fixingLabel: (p: CityProblem): string => `Fixing: ${problemTitle(p)}`,
  resolved: 'Resolved',
  /** The cause's numbers when the fix was picked: people (the ranking key), else what the cause counts. */
  was: (before: CityProblem, metric: FixMetric): string =>
    metric === 'affected'
      ? `was ${formatCount(before.affected)} residents and jobs`
      : `was ${before.code === 'landfill_filling' ? plural(before.count, 'landfill tile', 'landfill tiles') : plural(before.count, 'building', 'buildings')}`,
  fixShowHint: 'Go to the worst place left; the tool stays',
  back: 'Back to City issues',
  backHint: 'The list where you left it. It also comes back when you leave the tool (Esc or right click).',
  stopFix: 'Stop following this issue',
};

// ---------------------------------------------------------------- alerts

const num = (p: NotificationParams, key: string): number => {
  const v = Number(p[key]);
  return Number.isFinite(v) ? v : 0;
};
const str = (p: NotificationParams, key: string): string => String(p[key] ?? '');
const service = (p: NotificationParams): ServiceKind => {
  const s = str(p, 'service');
  return s === 'fire' || s === 'education' || s === 'health' ? s : 'police';
};

const stoppedRecovered: Record<StoppedReason, string> = {
  no_road: 'roads to civic buildings',
  no_power: 'power for civic buildings',
  no_water: 'water for civic buildings',
  unfunded: 'funding of civic buildings',
  worn_out: 'worn-out buildings',
  polluted: 'clean water for pumps',
};

/** What came back to normal, by the alert slot (`city-alerts.ts`). */
function recoveredItem(slot: string): string {
  const [what, which] = slot.split(':');
  if (what === 'overload') return `${serviceNames[service({ service: which ?? '' })].toLowerCase()} places`;
  if (what === 'stopped') return stoppedRecovered[which as StoppedReason] ?? 'civic buildings';
  if (what === 'street_waste') return 'waste collection';
  if (what === 'landfill') return 'landfill room';
  if (what === 'risk') return which === 'fire' ? 'fire risk' : 'crime';
  if (what === 'forecast') return 'the budget forecast';
  return slot;
}

const wasteCauses: Record<string, string> = {
  waste_unfunded: 'waste funding is 0%',
  waste_no_handling: 'there is no landfill and no working waste-to-energy plant',
  waste_landfill_full: 'the landfills are full',
  waste_capacity: 'collection is short of capacity',
};

export const alertTexts: Record<AlertKey, (p: NotificationParams) => NotificationText> = {
  service_overloaded: (p) => ({
    title: `${serviceNames[service(p)]}: no places left`,
    body: `${formatCount(num(p, 'units'))} ${serviceUnits[service(p)]} in ${plural(num(p, 'buildings'), 'building', 'buildings')} go unserved within reach. Raise funding or build another ${serviceBuilding[service(p)][0]}.`,
  }),
  facilities_stopped: (p) => ({
    title: stoppedTitles[(str(p, 'reason') as StoppedReason)] ?? 'Civic buildings stopped',
    body: `${plural(num(p, 'count'), 'building does', 'buildings do')} not work: ${stopReasons[str(p, 'reason') as StoppedReason] ?? str(p, 'reason')}.`,
  }),
  street_waste: (p) => ({
    title: 'Waste piles up on the streets',
    body: `${plural(num(p, 'buildings'), 'building has', 'buildings have')} more than ${FREE} units out: ${wasteCauses[str(p, 'cause')] ?? 'collection falls short'}.`,
  }),
  landfill_filling: (p) =>
    num(p, 'months') > 0
      ? { title: `Landfills full in ~${months(num(p, 'months'))}`, body: 'Zone more landfill or build a waste-to-energy plant before waste piles up.' }
      : { title: 'Landfills are full', body: 'Zone more landfill or build a waste-to-energy plant.' },
  high_risk: (p) =>
    str(p, 'risk') === 'fire'
      ? { title: 'High fire risk', body: `${formatCount(num(p, 'percent'))}% of residents and jobs are in buildings at fire risk ${ALERT_LEVEL} or more. Fire stations, water and waste collection lower it.` }
      : { title: 'High crime', body: `${formatCount(num(p, 'percent'))}% of residents and jobs are in buildings with crime ${ALERT_LEVEL} or more. Police stations and jobs lower it.` },
  forecast_deficit: (p) =>
    num(p, 'loans') > 0
      ? {
          title: 'Loan payments outrun the budget',
          body: `With today’s taxes and funding, the payments of ${plural(num(p, 'loans'), 'loan', 'loans')} take funds below zero in ${months(num(p, 'month'))}. Raise taxes or cut funding until they are paid off.`,
        }
      : {
          title: 'Deficit ahead',
          body: `With today’s taxes and funding, funds go below zero in ${months(num(p, 'month'))}. See the forecast in the Budget.`,
        },
  recovered: (p) => ({
    title: 'Back to normal',
    body: `Resolved: ${str(p, 'items').split(',').filter(Boolean).map(recoveredItem).join(', ')}.`,
  }),
  fire_damaged: (p) => ({
    title: 'Fire: a building is lost',
    body: `A fire burnt out ${kindNames[str(p, 'kind') as BuildingKind] ?? 'a building'}; it stands abandoned until the city clears it. In a fire station's reach most fires are put out; beyond it they burn buildings out.`,
  }),
  fire_extinguished: (p) => ({
    title: 'Fire put out',
    body: `A fire in ${kindNames[str(p, 'kind') as BuildingKind] ?? 'a building'} was put out by the fire station in reach; the building stands.`,
  }),
  funds_recovered: (p) => ({ title: 'Funds back above zero', body: `Funds: ${formatMoney(num(p, 'funds'))}. Building is possible again.` }),
  hotspot_appeared: (p) => ({
    title: num(p, 'hotspots') > 1 ? 'New fire hotspots' : 'New fire hotspot',
    body:
      `${formatCount(num(p, 'tiles'))} tiles of flammable buildings now stand close together: a fire may break out there (${formatCount(num(p, 'chance'))}% a month)` +
      (num(p, 'hotspots') > 1 ? `, and in ${plural(num(p, 'hotspots') - 1, 'more new hotspot', 'more new hotspots')}` : '') +
      (num(p, 'covered') > 0 ? '. A fire station reaches it: most fires there are put out.' : '. No fire station reaches all of it: a fire there burns buildings out.'),
  }),
};
