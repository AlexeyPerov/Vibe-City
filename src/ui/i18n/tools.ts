// Build tools of proto-2 (P2-09): names, prices and hints of the density brush, parks, services and
// waste tools, their families and palettes, and the lines the cursor tooltip adds to the price —
// upkeep at the current funding, capacity, reach, warnings and the density hint. Numbers of the rules
// come from BALANCE and the catalog; the figures of a preview come from the core (`ToolPreview.info`).

import { BALANCE } from '../../core/config/balance.ts';
import { placeableSpec, type KindRole } from '../../core/config/civic.ts';
import type { PlacementClearance } from '../../core/rules/cmd-place.ts';
import type { DesirabilityHarm, FireGain, IndustryHarm, ParkLift, PlacementEffect, PoliceGain, ServiceGain } from '../../core/sim/placement-effects.ts';
import type { LandfillOutlook, LandfillTerms, PlaceableTerms, PlacementGap, ZoneOutlook } from '../../core/sim/placement.ts';
import type { AllocatedService, Department, PlaceableKind, ZoneDensity } from '../../core/types.ts';
import type { DensityChange, ToolFamily, ToolId } from '../../game/tools/index.ts';
import { PLACED_KIND } from '../../game/tools/place.ts';
import { formatCount, formatMoney, formatSigned } from '../format.ts';
import { kindTitle } from './kinds.ts';

const RADIUS = BALANCE.roads.accessRadius;
const landfill = { ...BALANCE.sanitation.landfill, ...BALANCE.money.landfill };
const S = BALANCE.sanitation;
const { zoneCost } = BALANCE.money;
const { maxStage } = BALANCE.density;
const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;
const tiles = (n: number): string => plural(n, 'tile', 'tiles');

/** The kind a placement tool places (until P3-13's palettes: the successor of its proto-2 building). */
function placed(tool: ToolId): PlaceableKind {
  const kind = PLACED_KIND[tool];
  if (!kind) throw new RangeError(`${tool} places nothing`);
  return kind;
}

/** Names of the new tools (the older ones are in en.ts): the names of the kinds they place. */
export const newToolNames = {
  density: 'Density brush',
  'place-park': kindTitle(placed('place-park')),
  'place-plaza': kindTitle(placed('place-plaza')),
  'place-police': kindTitle(placed('place-police')),
  'place-fire': kindTitle(placed('place-fire')),
  'place-school': kindTitle(placed('place-school')),
  'place-hospital': kindTitle(placed('place-hospital')),
  landfill: 'Landfill',
  'place-recycling': kindTitle(placed('place-recycling')),
  'place-incinerator': kindTitle(placed('place-incinerator')),
} as const satisfies Partial<Record<ToolId, string>>;

/** `$2,500 + $200/month`: price and full upkeep (at 100% funding) of a placeable kind. */
export function placeablePrice(kind: PlaceableKind): string {
  const { cost, upkeep } = placeableSpec(kind);
  return `${formatMoney(cost)} + ${formatMoney(upkeep)}/month`;
}

/** Toolbar tip price lines of the new tools. */
export const newToolCosts = {
  density: `Low ${formatMoney(zoneCost.low)}, medium ${formatMoney(zoneCost.medium)}, high ${formatMoney(zoneCost.high)} per changed tile`,
  'place-park': placeablePrice(placed('place-park')),
  'place-plaza': placeablePrice(placed('place-plaza')),
  'place-police': placeablePrice(placed('place-police')),
  'place-fire': placeablePrice(placed('place-fire')),
  'place-school': placeablePrice(placed('place-school')),
  'place-hospital': placeablePrice(placed('place-hospital')),
  landfill: `${formatMoney(landfill.zoneCost)} + ${formatMoney(landfill.upkeepPerTile)}/month per tile`,
  'place-recycling': placeablePrice(placed('place-recycling')),
  'place-incinerator': placeablePrice(placed('place-incinerator')),
} as const satisfies Partial<Record<ToolId, string>>;

const spec = placeableSpec;
const NEEDS_ROAD_POWER = 'needs a road and power';
/** Police, fire, schools and health (P3-05–P3-07). */
const WORKS_WITHOUT = 'works without a road, power or water';
/** Residents per patient (AP-22). */
const PER_PATIENT = Math.round(1 / BALANCE.places.demand.health.R);

/** What a park lifts (P3-08): homes by its Res effect, shops by its Com effect, each fading out at its radius. */
function parkLine(kind: PlaceableKind): string {
  const effect = spec(kind).parkEffect;
  if (!effect) return '';
  const part = (who: string, e: { strength: number; radius: number }): string | null =>
    e.strength > 0 ? `${who} +${formatCount(e.strength)} fading out at ${formatCount(e.radius)} tiles` : null;
  const parts = [part('homes', effect.res), part('shops', effect.com)].filter((x): x is string => x !== null);
  return `Lifts ${parts.join(', ')} (all parks together: homes +${BALANCE.parks.cap.R}, shops +${BALANCE.parks.cap.C} at most)`;
}

/** The toolbar hint of a park tool: what it lifts, that it cleans the air, that it needs a road. */
function parkHint(kind: PlaceableKind): string {
  const air = spec(kind).air;
  return `${parkLine(kind)}${air && air.strength < 0 ? '; cleans the air' : ''}; needs a road`;
}

/** Toolbar tip hint lines of the new tools: what it does and needs. */
export const newToolHints = {
  density:
    'Drag over zoned lots to change their density, built or not. Buildings stay; one above the new limit stops growing',
  'place-park': parkHint(placed('place-park')),
  'place-plaza': parkHint(placed('place-plaza')),
  'place-police': `Cuts crime: strength ${formatCount(spec(placed('place-police')).strength)} at its centre, fading out at ${spec(placed('place-police')).radius} tiles; works without a road, power or water`,
  'place-fire': `Puts out fires: strength ${formatCount(spec(placed('place-fire')).strength)} at its centre, ${formatCount(spec(placed('place-fire')).strengthEdge)} at ${spec(placed('place-fire')).radius} tiles; works without power or water, without a road at 80%`,
  'place-school': `Teaches ${formatCount(spec(placed('place-school')).places)} pupils from homes within ${spec(placed('place-school')).radius} tiles of its centre; ${WORKS_WITHOUT}`,
  'place-hospital': `Treats ${formatCount(spec(placed('place-hospital')).places)} patients (one in ${PER_PATIENT} residents) within ${spec(placed('place-hospital')).radius} tiles of its centre; ${WORKS_WITHOUT}`,
  landfill: `Drag a block of ${landfill.minBlock}×${landfill.minBlock} tiles or more. A tile holds ${formatCount(landfill.capacityPerTile)} units of waste and takes ${formatCount(landfill.intakePerTile)} a month; needs a road. Homes and shops within ${landfill.nimby.radius} tiles dislike it. It cannot be cleared while it holds waste`,
  'place-recycling': `Takes ${Math.round(S.recycling.share * 100)}% off the whole city's waste while there are at most ${formatCount(spec(placed('place-recycling')).capacity)} residents a centre; ${NEEDS_ROAD_POWER}`,
  'place-incinerator': `Burns up to ${formatCount(spec(placed('place-incinerator')).capacity)} units of waste a month for the whole road network and pollutes; the next month gives ${formatCount(S.burning.mwhPerUnit)} MWh for every unit burnt, up to ${formatCount(spec(placed('place-incinerator')).output?.amount ?? 0)}; needs a road`,
} as const satisfies Partial<Record<ToolId, string>>;

const familyNames: Record<ToolFamily, string> = { parks: 'Parks', services: 'Services', waste: 'Waste' };
const range = (kinds: readonly PlaceableKind[]): string => {
  const costs = kinds.map((k) => spec(k).cost);
  return `${formatMoney(Math.min(...costs))}–${formatMoney(Math.max(...costs))}`;
};
/** Toolbar tip price line of a family. */
const SERVICE_TOOLS: readonly ToolId[] = ['place-police', 'place-fire', 'place-school', 'place-hospital'];
const familyCosts: Record<ToolFamily, string> = {
  parks: `${kindTitle(placed('place-park'))} ${formatMoney(spec(placed('place-park')).cost)}, ${kindTitle(placed('place-plaza')).toLowerCase()} ${formatMoney(spec(placed('place-plaza')).cost)}, plus upkeep`,
  services: `${range(SERVICE_TOOLS.map(placed))} each, plus upkeep`,
  waste: `Landfill ${formatMoney(landfill.zoneCost)} a tile; plants ${range([placed('place-recycling'), placed('place-incinerator')])}, plus upkeep`,
};
const familyHints: Record<ToolFamily, string> = {
  parks: `${kindTitle(placed('place-park'))} or ${kindTitle(placed('place-plaza')).toLowerCase()}`,
  services: SERVICE_TOOLS.map((t) => kindTitle(placed(t)).toLowerCase()).join(', ').replace(/^./, (c) => c.toUpperCase()).replace(/, ([^,]*)$/, ' or $1'),
  waste: `Landfill, ${kindTitle(placed('place-recycling')).toLowerCase()} or ${kindTitle(placed('place-incinerator')).toLowerCase()}`,
};

/** What a placeable kind's capacity counts, after the number, by its role (parks have their own line). */
const capacityLines: Partial<Record<KindRole, (capacity: string, radius: number, kind: PlaceableKind) => string>> = {
  power: (c) => `${c} MWh a month along connected roads`,
  water: (c, _r, kind) => `${c} m³ of water a month along connected roads; draws ${formatCount(spec(kind).powerUse)} MWh of power`,
  police: (c, r) => `Strength ${c} at its centre, fading out at ${formatCount(r)} tiles`,
  fire: (c, r, kind) => `Strength ${c} at its centre, fading to ${Math.round((100 * spec(kind).strengthEdge) / spec(kind).strength)}% of it at ${formatCount(r)} tiles`,
  education: (c, r) => `Teaches ${c} pupils within ${formatCount(r)} tiles of its centre`,
  health: (c, r) => `Treats ${c} patients within ${formatCount(r)} tiles of its centre`,
  waste: (c, _r, kind) =>
    spec(kind).output === null
      ? `Takes ${Math.round(S.recycling.share * 100)}% off the whole city's waste while there are at most ${c} residents a centre`
      : `Burns up to ${c} units a month, whole road network, for ${formatCount(S.burning.mwhPerUnit)} MWh a unit the next month; pollutes nearby`,
};

const departmentNames: Record<Department, string> = {
  police: 'police',
  fire: 'fire',
  education: 'education',
  health: 'health',
  parks: 'parks',
  waste: 'waste',
};

/** What a placeable building would lack to work once finished (warnings, never a refusal). */
const warnings: Record<PlacementGap, string> = {
  no_road: `No road to the highway within ${RADIUS} tiles: it will not work until one is built`,
  no_power: 'No spare power here now: it will not work without power',
  no_water: 'No spare water here now: it will not work without water',
  unfunded: 'Its department is funded at 0%: it will not work until it is funded',
};

const upkeepLine = (upkeep: number, funding: number | null, department: Department | null): string =>
  funding === null
    ? `+${formatMoney(upkeep)}/month upkeep`
    : department === null
      ? `+${formatMoney(upkeep)}/month upkeep at ${funding}% funding` // a power plant's own funding (P3-10)
      : `+${formatMoney(upkeep)}/month upkeep at ${funding}% ${departmentNames[department]} funding`;

/** Who loses what when buildings are replaced: "24 residents lose their homes and 6 jobs go". */
function displaced(c: Pick<PlacementClearance, 'residents' | 'jobs'>): string {
  const homes = c.residents > 0 ? `${plural(c.residents, 'resident loses a home', 'residents lose their homes')}` : null;
  const jobs = c.jobs > 0 ? `${plural(c.jobs, 'job goes', 'jobs go')}` : null;
  if (homes && jobs) return `${homes} and ${jobs}`;
  return homes ?? jobs ?? 'nobody lives or works there';
}

/** "9 homes, 5 shops and 12 empty lots": what a harm reaches; `null` when it reaches none of them. */
function harmed(h: Pick<DesirabilityHarm, 'homes' | 'shops' | 'lots'>): string | null {
  const parts = [
    h.homes > 0 ? plural(h.homes, 'home', 'homes') : null,
    h.shops > 0 ? plural(h.shops, 'shop', 'shops') : null,
    h.lots > 0 ? plural(h.lots, 'empty lot', 'empty lots') : null,
  ].filter((p): p is string => p !== null);
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)!}`;
}

/** What a service building gives, as "Would …" + the number (`ServiceGain` units; police and fire: `PoliceGain`, `FireGain`). */
const serviceGains: Record<AllocatedService, (n: string) => string> = {
  education: (n) => `teach ${n} more pupils`,
  health: (n) => `treat ${n} more patients`,
};

/** What people in reach go without, and who needs it ("needs a school"). */
const serviceLacks: Record<AllocatedService, { without: string; needs: string; has: string }> = {
  education: { without: 'without a school place', needs: 'needs a school', has: 'has a school place' },
  health: { without: 'without health care', needs: 'needs a clinic', has: 'has health care' },
};

const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/** Gaps that keep a placed building from working (funding aside: a 0% department gives no capacity at all). */
const STOPS: readonly PlacementGap[] = ['no_road', 'no_power', 'no_water'];

/** Density as the end of a sentence: what a lot may grow to. */
const growsTo = (density: ZoneDensity): string =>
  density === 'high' ? `stage ${maxStage.high} and 2×2 merges` : `stage ${maxStage[density]}`;

export const toolTexts = {
  families: familyNames,
  familyHints,
  familyCosts,
  familyCycle: (key: string): string => `Press ${key} again for the next`,
  /** Accessible name of the palette (a group of buttons above the toolbar). */
  palette: (family: ToolFamily): string => `${familyNames[family]}: what to build`,
  warnings,
  /** Placement preview: the upkeep it adds now and what it does at today's funding. */
  placementUpkeep: (t: PlaceableTerms): string => upkeepLine(t.upkeep, t.funding, spec(t.kind).department),
  placementEffect: (t: PlaceableTerms): string | null => {
    const { role } = spec(t.kind);
    if (role === 'parks') return parkLine(t.kind);
    const line = capacityLines[role];
    if (!line) return null;
    const text = line(formatCount(t.capacity), t.radius, t.kind);
    return t.capacity < t.nominal ? `${text} (${formatCount(t.nominal)} at 100%)` : text;
  },
  buildTime: (days: number): string | null => (days > 0 ? `Ready ${plural(days, 'day', 'days')} after placing` : null),
  /** Placement over zoned land (P2-D53): the empty lots whose zone it removes and the empty landfill it takes, free. */
  clears: (c: Pick<PlacementClearance, 'lots' | 'landfill'>): string | null => {
    const lots = c.lots > 0 ? `the zone of ${plural(c.lots, 'lot', 'lots')}` : null;
    const landfill = c.landfill > 0 ? plural(c.landfill, 'empty landfill tile', 'empty landfill tiles') : null;
    if (!lots && !landfill) return null;
    return `Clears ${[lots, landfill].filter((p) => p !== null).join(' and ')}`;
  },
  /** R/C/I buildings in the way of a placement without Shift: how to replace them and what that adds. */
  replaceHint: (c: Pick<PlacementClearance, 'buildings' | 'demolition'>): string => {
    const n = c.buildings.length;
    return `${plural(n, 'building', 'buildings')} in the way: hold Shift to replace ${n === 1 ? 'it' : 'them'} (+${formatMoney(c.demolition)} to demolish)`;
  },
  /** With Shift: what the placement takes down, its demolition (part of the price above) and who loses what. */
  replaces: (c: Pick<PlacementClearance, 'buildings' | 'demolition' | 'residents' | 'jobs'>): string =>
    `Demolishes ${plural(c.buildings.length, 'building', 'buildings')} (+${formatMoney(c.demolition)}): ${displaced(c)}`,
  /** Last month's operating result (taxes minus upkeep and interest), and the same with the upkeep this adds. */
  balance: (before: string, after: string): string => `Monthly result ${before} → ${after}`,
  /** Palette button: price, then upkeep at the current funding. */
  paletteUpkeep: (upkeep: number): string => `+${formatMoney(upkeep)}/mo`,
  paletteLabel: (name: string, t: PlaceableTerms, effect: string | null): string =>
    `${name}: ${formatMoney(t.cost)}, ${upkeepLine(t.upkeep, t.funding, spec(t.kind).department)}` + (effect ? `. ${effect}` : ''),
  landfillPaletteLabel: (l: LandfillTerms): string =>
    `Landfill: ${formatMoney(l.cost)} a tile, ${upkeepLine(l.upkeep, l.funding, 'waste')} a tile. ` +
    `A tile holds ${formatCount(l.storage)} units and takes ${formatCount(l.intake)} a month`,
  landfillPrice: (l: LandfillTerms): string => `${formatMoney(l.cost)}/tile`,
  /** Landfill preview. */
  landfillUpkeep: (o: LandfillOutlook): string => upkeepLine(o.upkeep, o.funding, 'waste'),
  landfillHolds: (o: LandfillOutlook): string =>
    `Holds ${formatCount(o.storage)} units, takes ${formatCount(o.intake)} a month`,
  landfillOffNetwork: (n: number): string =>
    `${tiles(n)} without a road to the highway within ${RADIUS} tiles: ${n === 1 ? 'it takes' : 'they take'} no waste until one is built`,
  /**
   * Zone preview: the lots (amber) that would get no building — with no road in reach, or with a road in
   * reach that does not reach the highway; zoned and charged all the same — and the lots without power yet.
   */
  zoneOffNetwork: (o: ZoneOutlook): string[] => {
    const lines: string[] = [];
    const none = o.offNetwork.length - o.unconnected;
    const they = (n: number): string => (n === 1 ? 'it' : 'they');
    if (none > 0) {
      lines.push(
        `${plural(none, 'tile has', 'tiles have')} no road to the highway within ${RADIUS} tiles: ${they(none)} will not develop until one is built`,
      );
    }
    if (o.unconnected > 0) {
      lines.push(
        `${plural(o.unconnected, 'tile has', 'tiles have')} a road within ${RADIUS} tiles that does not reach the highway: ${they(o.unconnected)} will not develop until it is connected`,
      );
    }
    // Nothing is built without power (P3-08): not amber, a plant usually comes next.
    if (o.unpowered > 0) {
      lines.push(`${plural(o.unpowered, 'tile has', 'tiles have')} no power yet: nothing is built until a power plant feeds the roads`);
    }
    return lines;
  },
  /**
   * What a placement would do around it (P2-D55): `tone` — `harm` for pollution (smog colour), `gain` for
   * people served and lots lifted, `muted` when it would add nothing. `null`: nothing worth a line (a
   * polluter far from homes, a department at 0% — its warning says so).
   */
  effect: (e: PlacementEffect, gaps: readonly PlacementGap[]): { text: string; tone: 'harm' | 'gain' | 'muted' } | null => {
    const stopped = gaps.some((g) => STOPS.includes(g));
    if (e.type === 'pollution') {
      const text = toolTexts.pollutes(e.harm);
      if (!text) return null;
      return { text: e.whileWorking ? `While it works: ${lowerFirst(text)}` : text, tone: 'harm' };
    }
    const line =
      e.type === 'service' ? toolTexts.serves(e.gain)
      : e.type === 'police' ? toolTexts.polices(e.gain)
      : e.type === 'fire' ? toolTexts.firefights(e.gain)
      : toolTexts.lifts(e.lift);
    if (!line) return null;
    return { text: stopped && line.tone === 'gain' ? `Once it works: ${lowerFirst(line.text)}` : line.text, tone: line.tone };
  },
  /** A polluter's footprint: "Pollutes 9 homes, 5 shops and 12 empty lots nearby: up to -20 desirability". */
  pollutes: (h: DesirabilityHarm): string | null => {
    const who = harmed(h);
    return who ? `Pollutes ${who} nearby: up to ${formatSigned(-h.most)} desirability` : null;
  },
  /** New industry (at the highest stage its density allows, P3-08): what it would pollute once grown. */
  industryPollutes: (h: IndustryHarm): string | null => {
    const who = harmed(h);
    return who ? `Its industry will pollute ${who}: up to ${formatSigned(-h.most)} desirability at stage ${h.stage}` : null;
  },
  /** New landfill: its NIMBY on homes, shops and lots within its radius (P3-09: SC4 −100 within 32, capped with the parks). */
  landfillNuisance: (h: DesirabilityHarm): string | null => {
    const who = harmed(h);
    return who
      ? `Nuisance to ${who} within ${landfill.nimby.radius} tiles: up to ${formatSigned(-h.most)} desirability`
      : null;
  },
  /** A service building: how many more it would serve now, against how many in its reach go without. */
  serves: (g: ServiceGain): { text: string; tone: 'gain' | 'muted' } | null => {
    if (g.capacity <= 0) return null;
    const lack = serviceLacks[g.service];
    if (g.gain <= 0) {
      return g.demandInReach <= 0
        ? { text: `Nobody within ${g.radius} tiles ${lack.needs} yet`, tone: 'muted' }
        : { text: `Everyone within ${g.radius} tiles already ${lack.has}: it would serve nobody new`, tone: 'muted' };
    }
    const text = `Would ${serviceGains[g.service](formatCount(g.gain))}`;
    return {
      text: g.unservedInReach > g.gain ? `${text} of ${formatCount(g.unservedInReach)} in its reach ${lack.without} now` : text,
      tone: 'gain',
    };
  },
  /**
   * A police building (P3-05): the homes whose crime its field would cut, by how much at most. `null` at 0 %
   * funding (the warning says it).
   */
  polices: (g: PoliceGain): { text: string; tone: 'gain' | 'muted' } | null => {
    if (!g.source) return null;
    const r = formatCount(Math.round(g.radius));
    if (g.inReach === 0) return { text: `No homes within ${r} tiles yet`, tone: 'muted' };
    if (g.homes === 0) return { text: `Homes within ${r} tiles already have all the police can do`, tone: 'muted' };
    return {
      text: `Would cut crime in ${plural(g.homes, 'home', 'homes')} (${plural(g.residents, 'resident', 'residents')}) by up to ${formatCount(g.most)}`,
      tone: 'gain',
    };
  },
  /**
   * A fire station (P3-06): the buildings whose fires it would put out more often, and how many it brings
   * into fire cover; at the spot without a road, that it works at 80 %. `null` at 0 % funding.
   */
  firefights: (g: FireGain): { text: string; tone: 'gain' | 'muted' } | null => {
    if (!g.source) return null;
    const r = formatCount(Math.round(g.radius));
    if (g.inReach === 0) return { text: `No homes, shops or factories within ${r} tiles yet`, tone: 'muted' };
    if (g.buildings === 0) return { text: `Buildings within ${r} tiles already have all the fire cover it can give`, tone: 'muted' };
    const cover = g.covered > 0 ? `, ${formatCount(g.covered)} of them newly in fire cover` : '';
    return {
      text: `Would put out more fires in ${plural(g.buildings, 'building', 'buildings')} (${plural(g.people, 'person', 'people')}): up to +${formatCount(g.most)}%${cover}`,
      tone: 'gain',
    };
  },
  /** A park or plaza: the home and shop lots it would lift, by how much at most. */
  lifts: (l: ParkLift): { text: string; tone: 'gain' | 'muted' } | null => {
    if (l.lots === 0) return { text: `No home or shop lots within ${l.radius} tiles to lift yet`, tone: 'muted' };
    if (l.lifted === 0) {
      return l.capped > 0
        ? { text: `Home and shop lots within ${l.radius} tiles already get the most parks give`, tone: 'muted' }
        : null; // parks funded at 0%: the warning says it
    }
    const text = `Lifts ${plural(l.lifted, 'home or shop lot', 'home and shop lots')} by up to ${formatSigned(l.most)} desirability`;
    return { text: l.capped > 0 ? `${text}; ${formatCount(l.capped)} more already get the most parks give` : text, tone: 'gain' };
  },
  /** Density brush preview: the downzone hint and what the lots may grow to. */
  densityLines: (c: DensityChange): string[] => {
    const lines: string[] = [];
    if (c.lowered > 0) {
      lines.push(`Lower density: buildings stay as they are; new growth only up to ${growsTo(c.density)}`);
      if (c.aboveLimit > 0) {
        lines.push(`${plural(c.aboveLimit, 'building is', 'buildings are')} above that: kept, but no longer grow`);
      }
    } else if (c.raised > 0) {
      lines.push(`Higher density: lots may grow up to ${growsTo(c.density)}`);
    }
    return lines;
  },
} as const;

/**
 * The New City option for local fires (GAME_DESIGN proto-3 §11, P3-06): from the first month, by
 * flammability and hotspots, at most `fire.maxPerMonth` a month; a fire station puts most out in its reach.
 */
export const newCityFireTexts = {
  fires: 'Local fires',
  firesHint:
    `Buildings may catch fire from the start — industry, dry blocks without water and crowded flammable districts most — at most ${BALANCE.fire.maxPerMonth} a month; ` +
    'in a fire station’s reach most are put out, beyond it a fire burns the building out. Fire risk still counts when off.',
} as const;
