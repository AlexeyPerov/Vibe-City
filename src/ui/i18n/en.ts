// UI strings (D-09: English UI). Sections per feature; numbers come from BALANCE, never hard-coded.

import { BALANCE } from '../../core/config/balance.ts';
import type { NotificationSeverity } from '../../core/events.ts';
import type { IssueCode } from '../../core/rules/commands.ts';
import type { BuildingKind, BuildingState, MapPreset, ZoneDensity, ZoneKey } from '../../core/types.ts';
import type { ToolId } from '../../game/tools/types.ts';
import type { SaveErrorCode } from '../../persistence/errors.ts';
import { formatAmount, formatCount, formatMoney, formatMoneyRate } from '../format.ts';
import { firstStepsTexts } from './first-steps.ts';
import { growthTexts, networkCauseText, overlayTexts } from './growth.ts';
import type { NetworkDiagnosis } from '../../core/sim/network-diagnosis.ts';
import { budgetTexts, buildingFundingTexts, servicesTexts } from './management.ts';
import { demandTexts } from './demand.ts';
import { alertTexts, inspectorTexts, mapTexts, problemTexts } from './diagnostics.ts';
import { notificationTexts, type NotificationText } from './notifications.ts';
import type { NotificationParams } from '../../core/sim/notifications.ts';
import type { UiNotificationKey } from '../../game/ui-snapshot.ts';
import { keepTexts, quickSaveTexts } from './saves.ts';
import { newCityFireTexts, newToolCosts, newToolHints, newToolNames, toolTexts } from './tools.ts';
import { ordinanceTexts } from './ordinances.ts';
import { undoTexts } from './undo.ts';
import { byKind, kindTitle } from './kinds.ts';

const toolNames: Record<ToolId, string> = {
  inspect: 'Inspect',
  road: 'Road',
  'zone-r': 'Residential zone',
  'zone-c': 'Commercial zone',
  'zone-i': 'Industrial zone',
  dezone: 'Dezone',
  bulldoze: 'Bulldoze',
  ...newToolNames,
};

const { money } = BALANCE;
const { zoneCost } = money;
/** The highest stage each density allows homes and shops (R, C) and industry (I), P5-02. */
const maxStage = { low: BALANCE.stages.bands.R.low[1], medium: BALANCE.stages.bands.R.medium[1], high: BALANCE.stages.bands.R.high[1] };
const maxStageI = { medium: BALANCE.stages.bands.I.medium[1], high: BALANCE.stages.bands.I.high[1] };
const perTile = (n: number): string => `${formatMoney(n)} per tile`;
/** The zone tools are priced by the density chosen in the HUD (P2-09). */
const zoneToolCost = `Low ${formatMoney(zoneCost.low)}, medium ${formatMoney(zoneCost.medium)}, high ${formatMoney(zoneCost.high)} per tile`;

/** Price line of each tool in its toolbar tooltip. */
const toolCosts: Record<ToolId, string> = {
  inspect: 'Free',
  road: `${perTile(money.road.cost)} + ${formatMoneyRate(money.road.upkeep)}/month`,
  bulldoze: `Road ${formatMoney(money.demolish.road)}, tree ${formatMoney(money.demolish.tree)}, building ${formatMoney(money.demolish.buildingPerLevelTile)} × stage per tile`,
  'zone-r': zoneToolCost,
  'zone-c': zoneToolCost,
  'zone-i': zoneToolCost,
  dezone: perTile(money.dezone),
  ...newToolCosts,
};

/** What each tool does, one line. */
const toolHints: Record<ToolId, string> = {
  inspect: 'Click a tile to see what is on it',
  road: 'Drag from a road or the highway; Shift swaps the bend',
  bulldoze: `Drag over roads, power lines, trees and buildings; on the Underground view it takes out pipes only (${formatMoney(BALANCE.networks.pipe.demolish)} a tile)`,
  'zone-r': 'Homes. Drag a rectangle near roads',
  'zone-c': 'Shops and offices. Drag a rectangle near roads',
  'zone-i': 'Workshops and factories. Drag a rectangle near roads',
  dezone: 'Remove zoning from empty lots',
  ...newToolHints,
};

/** The density picker of the zone tools (P2-09, GAME_DESIGN proto-2 §1). */
const densityNames: Record<ZoneDensity, string> = { low: 'Low', medium: 'Medium', high: 'High' };
/** What a density allows, as the end of a sentence. */
const densityHints: Record<ZoneDensity, string> = {
  low: `homes and shops grow up to stage ${maxStage.low}; industry is farms`,
  medium: `homes and shops grow up to stage ${maxStage.medium}, industry ${maxStageI.medium} (water from stage 4, industry from 2)`,
  high: `homes and shops grow up to stage ${maxStage.high}, industry ${maxStageI.high} (water from stage 4, industry from 2)`,
};
/** The picker button's second line: price and the stage it allows. */
const densityStages: Record<ZoneDensity, string> = {
  low: `stages 1–${maxStage.low}`,
  medium: `stages 1–${maxStage.medium}`,
  high: `stages 1–${maxStage.high}`,
};

/** Why a tool action cannot (fully) happen, by validation issue code. */
const issues: Record<IssueCode, string> = {
  insufficient_funds: 'Not enough money',
  occupied: 'Something is in the way: bulldoze it first',
  out_of_bounds: 'Outside the map',
  highway_protected: 'The highway cannot be demolished',
  on_road: 'Zones cannot go on roads',
  same_zone: 'Already zoned',
  same_density: 'Already zoned at this density',
  partial_footprint: 'A building changes density only with its whole lot: include all of its outlined tiles',
  special_zone: 'Landfill: free it and remove the zone first',
  buildings_in_way: 'Buildings in the way: hold Shift to replace them',
  power_line: 'A power line runs here: bulldoze it first',
  landfill_not_empty: 'The landfill still holds waste: it can be cleared only once the waste has decomposed',
  landfill_block: 'A landfill goes in blocks of at least 2×2 tiles',
  unknown_building: 'That building is no longer there',
  no_own_funding: 'This building has no funding of its own: its department sets it',
  loan_amount: `A loan is ${formatMoney(BALANCE.loans.min)}–${formatMoney(BALANCE.loans.max)} in steps of ${formatMoney(BALANCE.loans.step)}`,
  loan_limit: `${BALANCE.loans.maxCount} loans are already being repaid`,
  debt_limit: `The city may owe at most ${formatMoney(BALANCE.loans.maxDebt)}`,
  ordinance_too_early: 'Ordinances open after the first month',
  ordinance_requires: 'This ordinance needs a building the city does not have yet',
  ordinance_in_force: 'This ordinance is already in force',
  ordinance_not_in_force: 'This ordinance is not in force',
  on_water: 'On water: this needs land',
  bridge_shape: 'A bridge runs straight across the water, with land at both ends',
  bridge_too_long: `A bridge spans at most ${BALANCE.terrain.bridge.maxLength} tiles of water`,
  too_steep: `Too steep: roads climb at most ${BALANCE.terrain.slope.road} m a tile, zones need slopes of ${BALANCE.terrain.slope.zone} m or less, buildings ${BALANCE.terrain.slope.place} m or less across`,
  beach_no_water: 'A beach goes on the shore: one long side must face the water',
  undo_expired: 'Too late: the month it was built in has ended',
  undo_changed: 'It has changed since: bulldozed, rezoned or built over',
  undo_built: 'A building has appeared there since',
  undo_demolished: 'It demolished buildings to make room: they cannot be brought back',
  nothing_to_do: 'Nothing to change',
  invalid_value: 'Cannot do that here',
  unknown_command: 'Unknown action',
  not_implemented: 'Not available yet',
  dev_only: 'Debug builds only',
};

const zoneNames: Record<ZoneKey, string> = { R: 'Residential', C: 'Commercial', I: 'Industrial' };

const buildingNames: Record<BuildingKind, string> = {
  R: 'Residential building',
  C: 'Commercial building',
  I: 'Industrial building',
  ...byKind(kindTitle),
};

const buildingStates: Record<BuildingState, string> = {
  construction: 'Under construction',
  active: 'Active',
  abandoned: 'Abandoned',
};

const severities: Record<NotificationSeverity, string> = {
  hint: 'Tip',
  info: 'News',
  warning: 'Warning',
  critical: 'Critical',
};

const plural = (n: number, one: string, many: string): string => `${formatCount(n)} ${n === 1 ? one : many}`;

/** What went wrong with a save, by `SaveError` code. */
const saveErrors: Record<SaveErrorCode, string> = {
  unknown_format: 'This is not a Vibe City save',
  outdated_format: 'Saved by an older version; this build cannot read it',
  future_version: 'This save comes from a newer version of the game',
  corrupted: 'The save is damaged and cannot be loaded',
  not_found: 'There is no such save',
  invalid_name: 'Use letters, digits, - and _ for the name',
  storage: 'The storage is not available',
};

export const en = {
  tools: {
    names: toolNames,
    costs: toolCosts,
    hints: toolHints,
    issues,
    tiles: (n: number): string => (n === 1 ? '1 tile' : `${formatCount(n)} tiles`),
    toolbar: 'Build tools',
    ...toolTexts,
  },
  density: {
    title: 'Density',
    group: 'Zone density',
    names: densityNames,
    hints: densityHints,
    /** Price per changed tile, short (the picker button). */
    price: (d: ZoneDensity): string => formatMoney(zoneCost[d]),
    /** Price and the stage lots may grow to (the picker button's second line). */
    priceStage: (d: ZoneDensity): string => `${formatMoney(zoneCost[d])} · ${densityStages[d]}`,
    /** Accessible name of a picker button: what it is, what it allows, what it costs. */
    label: (d: ZoneDensity): string => `${densityNames[d]} density: ${densityHints[d]}; ${perTile(zoneCost[d])}`,
    /** The keys that step the density while the picker is shown. */
    keys: 'Lower / higher density: - and =',
  },
  zones: zoneNames,
  hud: {
    cityName: 'City name',
    rename: 'Rename the city',
    renameInput: 'New city name',
    date: 'Date',
    funds: 'Funds',
    monthNet: (delta: string, change: string | null): string =>
      `Operating result last month: ${delta} (taxes minus upkeep and interest)` +
      (change === null ? '' : `. Funds changed by ${change}, with loans and building costs.`),
    monthNetPending: 'First budget at the end of the month',
    population: 'Population',
    jobs: 'Jobs',
    budget: 'Budget',
    budgetHint: 'Taxes, funding, loan and forecast',
    services: 'Services',
    servicesHint: 'Police, fire, schools, clinics, waste and parks',
    saveLoad: 'Save / Load',
    saveLoadHint: (key: string): string => `Save, load, export and import cities. ${quickSaveTexts.topBarHint(key)}`,
    newCity: 'New',
    /** The New button's accessible name (its icon stands alone on a narrow window). */
    newCityLabel: 'New city',
    newCityHint: 'Start a new city',
    log: 'Notifications',
    logHint: (unread: number): string => (unread > 0 ? `Notifications (${formatCount(unread)} new)` : 'Notifications'),
  },
  graphics: {
    open: 'Graphics settings',
    title: 'Graphics',
    quality: 'Quality',
    levels: { high: 'High', low: 'Low' },
    hints: {
      high: 'Sun shadows and full resolution.',
      low: 'No shadows or effects, lower resolution on sharp screens: for slow computers.',
    },
    tiltShift: 'Tilt-shift',
    tiltShiftHint: 'Miniature look: blurs the top and bottom of the view.',
    tiltShiftLow: 'Needs High quality.',
  },
  speed: {
    group: 'Game speed',
    pause: 'Pause (Space)',
    resume: 'Resume (Space)',
    speeds: ['Pause', 'Normal speed', 'Fast', 'Fastest'] as const,
    hotkeys: 'Slower / faster: [ and ]',
  },
  demand: demandTexts,
  budget: {
    title: 'Budget',
    close: 'Close',
    closeHint: 'Close (Esc)',
    taxes: 'Taxes',
    /** What demand reads for a zone now: the set rate, or a higher one remembered for 90 days (P3-03). */
    demandRate: (rate: number, until: string | null): string =>
      until === null ? `demand sees ${formatCount(rate)}%` : `demand sees ${formatCount(rate)}% until ${until}`,
    demandRateHint: `Demand reads the highest rate of the last ${BALANCE.taxes.memoryDays} days: a raise acts at once, a cut after ${BALANCE.taxes.memoryDays} days`,
    /** Effect of a rate on the zone's demand, as a share of its jobs-and-people balance (`taxDemandFactor`). */
    taxEffect: (factor: number): string => {
      const percent = Math.round(factor * 100);
      return percent === 0 ? 'Demand ±0%' : `Demand ${percent > 0 ? '+' : '-'}${formatCount(Math.abs(percent))}%`;
    },
    taxEffectHint: `Share of the zone's demand from jobs and people that the rate adds or takes away: up to +${Math.round(BALANCE.taxes.demand.low * 100)}% at ${BALANCE.taxes.min}%, −${Math.round(BALANCE.taxes.demand.high * 100)}% at ${BALANCE.taxes.max}%`,
    taxHint: `Income follows the set rate right away. ${BALANCE.taxes.neutral}% is neutral for demand; above ${BALANCE.notifications.highTaxRate}% growth stops fast.`,
    /** The 90-day memory (P3-03, BALANCE §9), shown under the rates (P3-13). */
    taxMemoryHint: `Demand remembers the highest rate of the last ${BALANCE.taxes.memoryDays} days: a raise acts on demand at once, a cut only after ${BALANCE.taxes.memoryDays} days.`,
    neutralMark: `${BALANCE.taxes.neutral}%`,
    neutralMarkHint: 'Neutral: the rate neither draws nor drives off',
    lastMonth: 'Last month',
    noMonthYet: 'The first monthly report arrives at the end of this month.',
    income: 'Income',
    expenses: 'Expenses',
    total: 'Total',
    net: 'Balance',
    funds: 'Funds',
    history: `Last ${BALANCE.finance.historyMonths} months`,
    fundsChart: 'Funds',
    populationChart: 'Population',
    noHistory: 'Charts appear after the first month.',
    taxSlider: (zone: string): string => `${zone} tax rate`,
    ...budgetTexts,
  },
  services: servicesTexts,
  buildingFunding: buildingFundingTexts,
  info: {
    title: 'Tile',
    close: 'Close tile info',
    coords: (x: number, y: number): string => `Tile ${x}, ${y}`,
    /** Title of an unbuilt tile: a zoned lot, trees or open land. */
    lot: (zone: string): string => `${zone} lot`,
    trees: 'Trees',
    openLand: 'Open land',
    zone: 'Zone',
    noZone: 'None',
    road: 'Road',
    roads: { road: 'Street', highway: 'Highway' } as const,
    roadDisconnected: 'not connected to the highway',
    access: 'Road access',
    yes: 'Yes',
    no: 'No',
    tree: 'Trees',
    building: 'Building',
    buildings: buildingNames,
    states: buildingStates,
    stage: (stage: number): string => `Stage ${stage}`,
    residents: 'Residents',
    jobs: 'Jobs',
    output: { power: 'Power output', water: 'Water output' } as const,
    /** A station's output a month at its funding, and at 100 % when that is more (P3-10). */
    outputValue: (resource: 'power' | 'water', amount: number, nominal: number): string =>
      `${formatCount(amount)} ${resource === 'power' ? 'MWh' : 'm³'}/month` + (amount < nominal ? ` (${formatCount(nominal)} at 100%)` : ''),
    working: 'Working',
    notWorking: 'Not working',
    /** Wear of a plant or water building (P4-03): condition, years left at today's load and funding. */
    condition: 'Condition',
    conditionValue: (condition: number, yearsLeft: number | null, ended: boolean): string =>
      `${formatCount(condition)}%` +
      (ended ? ' — end of its life'
      : yearsLeft === null ? ''
      : yearsLeft < 1 ? ' — less than a year left'
      : ` — about ${plural(Math.round(yearsLeft), 'year', 'years')} left`),
    /** What age has done to its output and upkeep (P4-03), when it has done anything. */
    wearEffect: (output: number, upkeep: number): string =>
      `Output ${formatCount(Math.round(output * 100))}%, upkeep ${formatCount(Math.round(upkeep * 100))}% of a new one`,
    upkeep: 'Upkeep',
    perMonth: (money: string): string => `${money}/month`,
    uses: 'Uses',
    use: (power: number, water: number): string =>
      [power > 0 ? `${formatAmount(power)} MWh` : '', water > 0 ? `${formatAmount(water)} m³ of water` : ''].filter(Boolean).join(', '),
    age: 'Age',
    months: (n: number): string => plural(n, 'month', 'months'),
    readyIn: 'Ready in',
    days: (n: number): string => plural(n, 'day', 'days'),
    trouble: 'Missing needs',
    services: 'Services',
    power: 'Power',
    water: 'Water',
    desirability: 'Desirability',
    pollution: 'Pollution',
    waterPollution: 'Water pollution',
    /** The tile in the networks (P4-07). */
    gridLine: (g: { supply: number; demand: number } | null): string =>
      g === null
        ? 'Power grid: none within reach'
        : g.supply === 0
          ? `Power grid without a working plant (${formatAmount(g.demand)} MWh wanted)`
          : `Power grid: ${formatAmount(g.demand)} of ${formatAmount(g.supply)} MWh used (${formatAmount(Math.max(0, g.supply - g.demand))} spare)`,
    waterLine: (w: { supply: number; demand: number; distance: number } | null): string =>
      w === null
        ? `Water: no pipe within ${BALANCE.networks.pipe.reach} tiles`
        : `Water: ${w.distance === 0 ? 'on the pipes' : `${w.distance} ${w.distance === 1 ? 'tile' : 'tiles'} from the pipes`}, network ${formatAmount(w.demand)} of ${formatAmount(w.supply)} m³ used`,
    cause: (d: NetworkDiagnosis): string => {
      const text = networkCauseText(d);
      return text.charAt(0).toUpperCase() + text.slice(1);
    },
    pipeUnder: (pipe: 'pipe' | 'broken'): string =>
      pipe === 'broken' ? 'Broken pipe under this tile: water funding above 90% repairs it, or relay it with the pipe tool' : 'Water pipe under this tile',
    lineHere: 'Power line on this tile',
    /** A pump or tower over water polluted above the SC4 limit (P4-04). */
    pumpPolluted: `The water under it is polluted above ${BALANCE.waterPollution.pumpStopsAbove}: it pumps nothing until a water treatment plant cleans it`,
  },
  /** The station window of a plant or water building (P4-07). */
  station: {
    title: 'Station',
    grid: 'Its grid',
    network: 'Its network',
    networkValue: (n: { resource: 'power' | 'water'; supply: number; demand: number }): string => {
      const unit = n.resource === 'power' ? 'MWh' : 'm³';
      if (n.supply <= 0) return `${formatAmount(n.demand)} ${unit} wanted, nothing made`;
      return `${formatAmount(n.demand)} of ${formatAmount(n.supply)} ${unit} used (load ${formatCount(Math.round((n.demand / n.supply) * 100))}%)`;
    },
    aging: 'Ages',
    agingValue: (rate: number, load: number): string =>
      `${rate.toFixed(2)} years of life a year (load ${formatCount(Math.round(load * 100))}%: more load and less funding age it faster)`,
    upkeepGrowth: 'Upkeep for its age',
    upkeepGrowthValue: (factor: number): string => `+${formatCount(Math.round((factor - 1) * 100))}% of a new one`,
    asNew: 'As new, at this funding',
    asNewValue: (resource: 'power' | 'water', amount: number): string => `${formatCount(amount)} ${resource === 'power' ? 'MWh' : 'm³'}/month`,
    strike: `Its department is on strike: it works at ${Math.round(BALANCE.utilityStrikes.efficiency * 100)}%`,
    polluted: (pollution: number): string =>
      `Stopped: water pollution ${formatCount(pollution)} under it (pumps stop above ${BALANCE.waterPollution.pumpStopsAbove}). A water treatment plant nearby cleans it`,
    replace: (demolish: string, build: string): string => `Bulldoze it (${demolish}) and build a new one (${build}): a new one starts as new`,
  },
  growth: growthTexts,
  overlays: overlayTexts,
  inspect: inspectorTexts,
  maps: mapTexts,
  issues: problemTexts,
  /** The first steps checklist of a new city (P2-D49). */
  firstSteps: firstStepsTexts,
  undo: undoTexts,
  ordinances: ordinanceTexts,
  /** The controls window (`?` or F1, the keyboard button of the top bar). */
  controls: {
    title: 'Controls',
    open: 'Controls and hotkeys (? or F1)',
    mouse: 'Mouse',
    camera: 'Camera, time and saving',
    tools: 'Build tools',
    rows: {
      left: ['Left button', 'Use the tool: click, or drag a road, a zone or an area'],
      pan: ['Right or middle drag', 'Pan the camera'],
      right: ['Right click', 'Cancel the drag; otherwise back to Inspect'],
      wheel: ['Wheel', 'Zoom to the cursor'],
      demand: ['Click a demand bar', "Why that zone's demand is what it is; again: close"],
      keys: ['W A S D / arrows', 'Pan the camera'],
      space: ['Space', 'Pause / resume'],
      speed: ['[ / ]', 'Slower / faster'],
      escape: ['Esc', 'Close the demand panel, the Budget or Services panel, City issues or the log; else cancel the drag, then back to Inspect (after a City issues fix: back to the list), then clear the selection'],
      grid: ['G', 'Grid on / off (always on while building)'],
      maps: ['O', 'Cycle the maps'],
      perf: ['F3', 'Performance overlay'],
      help: ['? or F1', 'This window'],
      density: ['- / =', 'Lower / higher zone density (zone tools and the density brush)'],
      shift: ['Shift while dragging a road', 'The other bend'],
      replace: ['Shift + click with a building', 'Replace the homes, shops and factories in the way (their demolition is added)'],
    } as const satisfies Record<string, readonly [string, string]>,
    family: (kinds: string): string => `${kinds}; press again for the next`,
    /** P3-13: eight family keys, two to a row; one line says what a family key does. */
    familyKeys: ['A family key', 'Picks the kind you used last and shows the palette of the family; press it again for the next kind'] as const,
  },
  notifications: {
    /** The simulation's notifications and the session's alerts (P2-11). */
    texts: { ...notificationTexts, ...alertTexts } as Record<UiNotificationKey, (p: NotificationParams) => NotificationText>,
    severities,
    dismiss: 'Dismiss',
    log: 'Notifications',
    empty: 'Nothing yet. News and warnings about the city appear here.',
    showOnMap: 'Show on the map',
    clear: 'Mark all read',
    /** Fix buttons of notifications that are not a build target of the city summary. */
    fixes: {
      overview: 'Open the budget',
      forecast: 'Open the forecast',
      funding: 'Open funding',
      loan: 'Open the loans',
      housing: 'Zone housing',
      bulldoze: 'Bulldoze it',
    },
  },
  saves: {
    title: 'Save / Load',
    modes: {
      files: 'Files',
      browser: 'Browser storage',
    },
    modeHints: {
      files: 'Dev server: saves are JSON files in the saves/ folder of the project',
      browser: 'Saves stay in this browser (IndexedDB). Export a file to keep a copy elsewhere.',
    },
    saveAs: 'Save as',
    nameHint: (slot: string): string => (slot ? `Saves as “${slot}”` : 'Letters and digits make the name'),
    save: 'Save',
    overwrite: 'Overwrite?',
    overwriteHint: (slot: string): string => `“${slot}” exists: press again to replace it`,
    list: 'Saved cities',
    loading: 'Loading saves…',
    empty: 'No saves yet.',
    autosave: 'Autosave',
    autosaveHint: 'Written every 12 game months and when you leave the tab; opening the game continues it',
    unreadable: 'Unreadable file',
    outdated: 'Saved by an older version; this build cannot read it',
    outdatedHint: 'Old saves are not kept while the game is in active development: delete it',
    load: 'Load',
    loadHint: (name: string): string => `Load “${name}”: the current city is replaced`,
    delete: 'Delete',
    deleteHint: (name: string): string => `Delete “${name}”`,
    confirmDelete: 'Delete?',
    yes: 'Yes',
    no: 'No',
    population: (n: number): string => plural(n, 'resident', 'residents'),
    mapSize: (w: number, h: number): string => `${w}×${h}`,
    savedAt: (when: string): string => `saved ${when}`,
    export: 'Export file',
    exportHint: 'Download the current city as a .citysave.json file',
    import: 'Import file',
    importHint: 'Load a city from a .citysave.json file: the current city is replaced',
    saved: (slot: string): string => `Saved as “${slot}”`,
    deleted: (slot: string): string => `Deleted “${slot}”`,
    exported: (file: string): string => `Exported ${file}`,
    startFailed: (name: string): string => `Could not load “${name}” at start, a new city began instead.`,
    errors: saveErrors,
    ...keepTexts,
    quick: quickSaveTexts,
  },
  newCity: {
    title: 'New city',
    name: 'City name',
    seed: 'Map seed',
    seedHint: 'The same seed always makes the same map',
    reroll: 'Random seed',
    size: 'Map size',
    sizeLabel: (n: number): string => `${n} × ${n}`,
    sizeHints: { 32: 'Small', 64: 'Standard', 128: 'Large' } as const,
    terrain: 'Terrain',
    presets: {
      flat: { name: 'Flat', hint: 'Level land, no water' },
      hills: { name: 'Hills', hint: 'Rolling hills, no water' },
      coast: { name: 'Coast', hint: 'Sea along one edge' },
      river: { name: 'River', hint: 'A river across the highway' },
      lakes: { name: 'Lakes', hint: 'Hills with lakes' },
    } as const satisfies Record<MapPreset, { name: string; hint: string }>,
    previewLabel: 'Map preview',
    previewCaption: 'The map this seed makes. The land stays as it is: no terraforming.',
    create: 'Create city',
    cancel: 'Cancel',
    invalidName: `Use 1–${BALANCE.city.nameMaxLength} characters`,
    invalidSeed: 'Use a whole number from 0 to 4294967295',
    /** P3-13 (GAME_DESIGN proto-3 §1): one economy, no difficulty to choose. */
    start: `Every city starts with ${formatMoney(BALANCE.economy.startingFunds)} and ${BALANCE.taxes.default}% taxes.`,
    ...newCityFireTexts,
    note: keepTexts.newCityNote,
    keepFailed: keepTexts.keepFailed,
    createAnyway: keepTexts.createAnyway,
  },
} as const;
