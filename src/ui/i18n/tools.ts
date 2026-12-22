// Build tools (P2-09, P3-13): names, prices and hints of the density brush, landfill and the placement tool
// of every catalog kind, their eight families and palettes, and the lines the cursor tooltip adds to the price —
// upkeep at the current funding, capacity, reach, warnings and the density hint. Numbers of the rules
// come from BALANCE and the catalog; the figures of a preview come from the core (`ToolPreview.info`).

import { BALANCE } from '../../core/config/balance.ts';
import { kindsOfRole, PLACEABLE_KINDS, placeableSpec, type KindRole } from '../../core/config/civic.ts';
import type { PlacementClearance } from '../../core/rules/cmd-place.ts';
import type { DesirabilityHarm, FireGain, IndustryHarm, ParkLift, PlacementEffect, PoliceGain, ServiceGain, WaterEffect } from '../../core/sim/placement-effects.ts';
import type { LandfillOutlook, LandfillTerms, LineOutlook, LineTerms, PipeOutlook, PlaceableTerms, PlacementGap, ZoneOutlook } from '../../core/sim/placement.ts';
import type { AllocatedService, Department, PlaceableKind, ZoneDensity } from '../../core/types.ts';
import { placeToolOf, type DensityChange, type PlaceToolId, type ToolFamily } from '../../game/tools/index.ts';
import { formatCount, formatMoney, formatMoneyRate, formatSigned } from '../format.ts';
import { kindName, kindTitle } from './kinds.ts';

const RADIUS = BALANCE.roads.accessRadius;
const LINE = BALANCE.networks.powerLine;
const PIPE = BALANCE.networks.pipe;
const landfill = { ...BALANCE.sanitation.landfill, ...BALANCE.money.landfill };
const S = BALANCE.sanitation;
const { zoneCost } = BALANCE.money;
const maxStage = { low: BALANCE.stages.bands.R.low[1], medium: BALANCE.stages.bands.R.medium[1], high: BALANCE.stages.bands.R.high[1] };
const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;
const tiles = (n: number): string => plural(n, 'tile', 'tiles');
const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);
const capitalFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** `$2,500 + $200/month`: price and full upkeep (at 100% funding) of a placeable kind. */
export function placeablePrice(kind: PlaceableKind): string {
  const { cost, upkeep } = placeableSpec(kind);
  return `${formatMoney(cost)} + ${formatMoney(upkeep)}/month`;
}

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

/**
 * Its own air (P3-08, SC4 strength on the footprint and radius from its edge): "Air pollution +200 on its
 * tiles, fading out at 16 tiles" or, for a park, "Cleans the air: −7 …"; `null` without air.
 */
export function airLine(kind: PlaceableKind): string | null {
  const air = spec(kind).air;
  if (!air || air.strength === 0) return null;
  const fade = `on its tiles, fading out at ${formatCount(air.radius)} ${air.radius === 1 ? 'tile' : 'tiles'}`;
  return air.strength > 0
    ? `Air pollution +${formatCount(air.strength)} ${fade}`
    : `Cleans the air: ${formatSigned(air.strength)} ${fade}`;
}

/** The toolbar hint of a park: what it lifts, that it cleans the air, that it needs a road. */
function parkHint(kind: PlaceableKind): string {
  const air = spec(kind).air;
  return `${parkLine(kind)}${air && air.strength < 0 ? '; cleans the air' : ''}; needs a road`;
}

/** What a kind does and needs, one line (the palette's tip and the Controls window). */
function kindHint(kind: PlaceableKind): string {
  const k = spec(kind);
  switch (k.role) {
    case 'police':
      return `Cuts crime: strength ${formatCount(k.strength)} at its centre, fading out at ${k.radius} tiles; ${WORKS_WITHOUT}`;
    case 'fire':
      return `Puts out fires: strength ${formatCount(k.strength)} at its centre, ${formatCount(k.strengthEdge)} at ${k.radius} tiles; works without power or water, without a road at 80%`;
    case 'education':
      return `Teaches ${formatCount(k.places)} pupils from homes within ${k.radius} tiles of its centre; ${WORKS_WITHOUT}`;
    case 'health':
      return `Treats ${formatCount(k.places)} patients (one in ${PER_PATIENT} residents) within ${k.radius} tiles of its centre; ${WORKS_WITHOUT}`;
    case 'parks':
      return parkHint(kind);
    case 'power': {
      const air = airLine(kind);
      return `${formatCount(k.capacity)} MWh a month for its power grid: buildings and zones within ${LINE.reach} tiles of it, of each other or of a power line; needs a road; ${air ? lowerFirst(air) : 'no air pollution'}`;
    }
    case 'water':
      return k.output === null
        ? `Cleans water pollution: ${formatCount(-(k.waterPollution?.strength ?? 0))} off on its lot, ${formatCount(-(k.waterPollution?.edge ?? 0))} at ${k.waterPollution?.radius ?? 0} tiles; needs ${formatCount(k.powerUse)} MWh of power itself`
        : `${formatCount(k.capacity)} m³ of water a month for the pipes it touches, watering ${PIPE.reach} tiles around them; needs a road and ${formatCount(k.powerUse)} MWh of power itself`;
    case 'waste':
      return k.output === null
        ? `Takes ${Math.round(S.recycling.share * 100)}% off the whole city's waste while there are at most ${formatCount(k.capacity)} residents a centre; ${NEEDS_ROAD_POWER}`
        : `Burns up to ${formatCount(k.capacity)} units of waste a month for the whole road network and pollutes; the next month gives ${formatCount(S.burning.mwhPerUnit)} MWh for every unit burnt, up to ${formatCount(k.output.amount)}; needs a road`;
  }
}

const placeTools = (make: (kind: PlaceableKind) => string): Record<PlaceToolId, string> =>
  Object.fromEntries(PLACEABLE_KINDS.map((k) => [placeToolOf(k), make(k)])) as Record<PlaceToolId, string>;

/** Names of the tools without one in en.ts: the density brush, landfill and one per placeable kind (P3-13). */
export const newToolNames: Record<'density' | 'landfill' | 'power-line' | 'pipe' | PlaceToolId, string> = {
  density: 'Density brush',
  landfill: 'Landfill',
  'power-line': 'Power line',
  pipe: 'Water pipe',
  ...placeTools(kindTitle),
};

/** Toolbar and palette tip price lines of those tools. */
export const newToolCosts: Record<'density' | 'landfill' | 'power-line' | 'pipe' | PlaceToolId, string> = {
  density: `Low ${formatMoney(zoneCost.low)}, medium ${formatMoney(zoneCost.medium)}, high ${formatMoney(zoneCost.high)} per changed tile`,
  landfill: `${formatMoney(landfill.zoneCost)} + ${formatMoney(landfill.upkeepPerTile)}/month per tile`,
  'power-line': `${formatMoney(LINE.cost)} + ${formatMoneyRate(LINE.upkeep)}/month per tile`,
  pipe: `${formatMoney(PIPE.cost)} + ${formatMoneyRate(PIPE.upkeep)}/month per tile`,
  ...placeTools(placeablePrice),
};

/** Tip hint lines of those tools: what it does and needs. */
export const newToolHints: Record<'density' | 'landfill' | 'power-line' | 'pipe' | PlaceToolId, string> = {
  pipe: `Drag pipes under the city from a water pump or tower; Shift swaps the bend. Pipes lie under roads, zones and buildings and water ${PIPE.reach} tiles around them; nothing else carries water. The view goes underground while the tool is in use`,
  'power-line': `Drag from a power plant towards your zones; Shift swaps the bend. Power reaches ${LINE.reach} tiles from a plant, a line, a building or a zone, and jumps roads; roads themselves carry none. Zones, buildings and roads on the way are skipped for free`,
  density:
    'Drag over zoned lots to change their density, built or not. Buildings stay; one above the new limit stops growing',
  landfill: `Drag a block of ${landfill.minBlock}×${landfill.minBlock} tiles or more. A tile holds ${formatCount(landfill.capacityPerTile)} units of waste and takes ${formatCount(landfill.intakePerTile)} a month; needs a road. Homes and shops within ${landfill.nimby.radius} tiles dislike it. It cannot be cleared while it holds waste`,
  ...placeTools(kindHint),
};

const familyNames: Record<ToolFamily, string> = {
  police: 'Police',
  fire: 'Fire',
  education: 'Education',
  health: 'Health',
  parks: 'Parks',
  power: 'Power',
  water: 'Water',
  waste: 'Waste',
};
const range = (kinds: readonly PlaceableKind[]): string => {
  const costs = kinds.map((k) => spec(k).cost);
  const lo = Math.min(...costs);
  const hi = Math.max(...costs);
  return lo === hi ? formatMoney(lo) : `${formatMoney(lo)}–${formatMoney(hi)}`;
};
const joinOr = (parts: readonly string[]): string =>
  parts.length <= 1 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(', ')} or ${parts.at(-1)!}`;
const upperFirst = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
const FAMILY_ROLES = ['police', 'fire', 'education', 'health', 'parks', 'power', 'water'] as const;

/** Toolbar tip price line of a family. */
const familyCosts: Record<ToolFamily, string> = {
  ...(Object.fromEntries(FAMILY_ROLES.map((r) => [r, `${range(kindsOfRole(r))}, plus upkeep`])) as Record<(typeof FAMILY_ROLES)[number], string>),
  waste: `Landfill ${formatMoney(landfill.zoneCost)} a tile; plants ${range(kindsOfRole('waste'))}, plus upkeep`,
};
/** Toolbar tip line of a family: its kinds. */
const familyHints: Record<ToolFamily, string> = {
  ...(Object.fromEntries(FAMILY_ROLES.map((r) => [r, upperFirst(joinOr(kindsOfRole(r).map(kindName)))])) as Record<(typeof FAMILY_ROLES)[number], string>),
  waste: `Landfill, ${joinOr(kindsOfRole('waste').map(kindName))}`,
};

/** What a placeable kind's capacity counts, after the number, by its role (parks have their own line). */
const capacityLines: Partial<Record<KindRole, (capacity: string, radius: number, kind: PlaceableKind) => string>> = {
  power: (c) => `${c} MWh a month for its power grid`,
  water: (c, _r, kind) =>
    spec(kind).output === null
      ? `Cleans water pollution nearby; draws ${formatCount(spec(kind).powerUse)} MWh of power`
      : `${c} m³ of water a month for its pipes; draws ${formatCount(spec(kind).powerUse)} MWh of power`,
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
  power: 'power',
  water: 'water',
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

/** Gaps that keep a placed building from working (funding aside: a 0% department gives no capacity at all). */
const STOPS: readonly PlacementGap[] = ['no_road', 'no_power', 'no_water'];

/** Density as the end of a sentence: what a lot may grow to. */
const growsTo = (density: ZoneDensity): string => `stage ${maxStage[density]}`;

export const toolTexts = {
  families: familyNames,
  familyHints,
  familyCosts,
  familyCycle: (key: string): string => `Press ${key} again for the next`,
  /** P5-01: the part of a road over water (AP-45: ×5 a tile, straight, at most 16 tiles). */
  bridge: (tiles: number, cost: number): string => `Bridge ${formatCount(tiles)} ${tiles === 1 ? 'tile' : 'tiles'}: ${formatMoney(cost)}`,
  /** P5-04: a road to the map edge on the city's network (AP-52). */
  simNation: (officeCap: number): string => `Connects to SimNation: +${formatCount(officeCap)} office cap`,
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
  /** Placement preview and palette: its own air pollution (or cleaning) by the catalog (P3-08). */
  placementAir: (kind: PlaceableKind): string | null => airLine(kind),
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
  /**
   * This month's operating result (taxes minus upkeep and interest) as it would close now, with this month's
   * builds — the budget's "This month" column — and the same with the upkeep this adds.
   */
  balance: (before: string, after: string): string => `This month's result ${before} → ${after}`,
  /** Palette button: price, then upkeep at the current funding. */
  paletteUpkeep: (upkeep: number): string => `+${formatMoney(upkeep)}/mo`,
  paletteLabel: (name: string, t: PlaceableTerms, effect: string | null, air: string | null = null): string =>
    `${name} (${spec(t.kind).w}×${spec(t.kind).h}): ${formatMoney(t.cost)}, ${upkeepLine(t.upkeep, t.funding, spec(t.kind).department)}` +
    (effect ? `. ${effect}` : '') +
    (air ? `. ${air}` : ''),
  landfillPaletteLabel: (l: LandfillTerms): string =>
    `Landfill: ${formatMoney(l.cost)} a tile, ${upkeepLine(l.upkeep, l.funding, 'waste')} a tile. ` +
    `A tile holds ${formatCount(l.storage)} units and takes ${formatCount(l.intake)} a month`,
  landfillPrice: (l: LandfillTerms): string => `${formatMoney(l.cost)}/tile`,
  linePrice: (l: LineTerms): string => `${formatMoney(l.cost)}/tile`,
  lineTileUpkeep: (l: LineTerms): string => `+${formatMoneyRate(l.upkeep)}/mo`,
  linePaletteLabel: (l: LineTerms): string =>
    `Power line: ${formatMoney(l.cost)} a tile, +${formatMoneyRate(l.upkeep)}/month a tile at ${l.funding}% power funding. ` +
    `Power reaches ${l.reach} tiles from it and jumps roads`,
  /** Power line preview (P4-01): upkeep at the power level, skipped tiles, what the line connects. */
  lineUpkeep: (o: LineOutlook): string => upkeepLine(o.upkeep, o.funding, 'power'),
  lineSkipped: (o: LineOutlook): string | null =>
    o.skipped > 0 ? `${plural(o.skipped, 'tile', 'tiles')} skipped for free: roads are jumped, zones and buildings carry power themselves` : null,
  lineConnects: (o: LineOutlook): string => {
    if (o.powered === 0) return `No working power plant within ${LINE.reach} tiles of the line yet: it carries no power until one is connected`;
    const grid = `(grid: ${formatCount(Math.round(o.demand))} of ${formatCount(o.supply)} MWh)`;
    // What the networks would light with the line (P4-07): lots and buildings that have no power now.
    if (o.lots > 0 || o.buildings > 0) {
      const plant = o.plant ? kindTitle(o.plant) : 'A power plant';
      const what = [o.lots > 0 ? plural(o.lots, 'lot', 'lots') : null, o.buildings > 0 ? plural(o.buildings, 'building', 'buildings') : null].filter(Boolean).join(' and ');
      return `Connects ${o.plant ? lowerFirst(plant) : 'a power plant'} to ${what} ${grid}`;
    }
    if (o.unpowered > 0) {
      const what = o.newlyPowered > 0 ? `buildings needing ${formatCount(Math.round(o.newlyPowered))} MWh a month` : `${plural(o.unpowered, 'district', 'districts')} without power`;
      return `Connects a power plant to ${what} ${grid}`;
    }
    return `Power reaches ${LINE.reach} tiles around the line ${grid}`;
  },
  /** A line joining grids that each have a plant (P4-07): they become one grid, their plants share its load. */
  lineJoins: (o: LineOutlook): string | null => (o.powered >= 2 ? `Joins ${formatCount(o.powered)} powered grids into one: their plants share its load` : null),
  /** The bulldozer on the Underground view (P4-02): pipes only, nothing above them. */
  removesPipes: `Removes pipes (${formatMoney(BALANCE.networks.pipe.demolish)} a tile); roads and buildings above stay`,
  /** Pipe preview (P4-02): upkeep at the water level, skipped and relaid tiles, the networks it joins. */
  pipeUpkeep: (o: PipeOutlook): string => upkeepLine(o.upkeep, o.funding, 'water'),
  pipeSkipped: (o: PipeOutlook): string | null => {
    const parts = [o.skipped > 0 ? `${plural(o.skipped, 'pipe tile', 'pipe tiles')} already there, skipped for free` : null, o.relaid > 0 ? `${plural(o.relaid, 'broken tile', 'broken tiles')} laid again` : null];
    const text = parts.filter((p) => p !== null).join('; ');
    return text === '' ? null : text.charAt(0).toUpperCase() + text.slice(1);
  },
  pipeConnects: (o: PipeOutlook): string =>
    o.working > 0
      ? o.watered > 0
        ? `Waters ${plural(o.watered, 'building', 'buildings')} more, ${PIPE.reach} tiles around the pipes`
        : `Waters ${PIPE.reach} tiles around the pipes from a working pump`
      : `No working water pump or tower on these pipes yet: they carry no water until one is connected`,
  /** Pipes that join a network short of water (P4-07): the radius shrinks, the farthest stay dry. */
  pipeDry: (o: PipeOutlook): string | null =>
    o.working > 0 && o.dry > 0 ? `Leaves ${plural(o.dry, 'building', 'buildings')} without water: not enough pumps for the network` : null,
  pipePrice: (cost: number): string => `${formatMoney(cost)}/tile`,
  pipeTileUpkeep: (upkeep: number): string => `+${formatMoneyRate(upkeep)}/mo`,
  pipePaletteLabel: (cost: number, upkeep: number, funding: number): string =>
    `Water pipe: ${formatMoney(cost)} a tile, +${formatMoneyRate(upkeep)}/month a tile at ${funding}% water funding. ` +
    `Waters ${PIPE.reach} tiles around it, under roads and buildings`,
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
    // Nothing is built without power (P3-08): not amber, a line or a plant usually comes next (P4-01).
    if (o.unpowered > 0) {
      lines.push(
        `${plural(o.unpowered, 'tile has', 'tiles have')} no power yet: nothing is built until a power plant or a power line is within ${LINE.reach} tiles of the zone`,
      );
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
  /**
   * What a plant does to the water (P4-04): a polluter fouls homes' water (their health) and may stop pumps and towers;
   * the treatment plant cleans it and brings stopped ones back. `null`: a polluter that reaches nothing.
   */
  waterEffect: (w: WaterEffect): { text: string; tone: 'harm' | 'gain' | 'muted' } | null => {
    const pumps = (n: number): string => plural(n, 'water pump or tower', 'water pumps or towers');
    const health = `up to ${formatSigned(Math.round(w.health))} health`;
    if (w.strength < 0) {
      const parts = [w.homes > 0 ? `Cleans the water of ${plural(w.homes, 'home', 'homes')}: ${health}` : '', w.restores > 0 ? `brings ${w.restores === 1 ? '1 stopped water pump or tower' : `${formatCount(w.restores)} stopped water pumps or towers`} back` : ''].filter(Boolean);
      if (parts.length === 0) return { text: 'No polluted water in its reach to clean now', tone: 'muted' };
      return { text: capitalFirst(parts.join('; ')), tone: 'gain' };
    }
    const parts = [w.homes > 0 ? `Fouls the water of ${plural(w.homes, 'home', 'homes')}: ${health}` : '', w.stops > 0 ? `stops ${pumps(w.stops)}` : ''].filter(Boolean);
    return parts.length === 0 ? null : { text: capitalFirst(parts.join('; ')), tone: 'harm' };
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
