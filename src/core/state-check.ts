// Consistency checks of the parts of a GameState that proto-2 and proto-3 added (P2-00, P3-00): explicit
// bounds the loader applies to every save and tests apply to every state they build. Each returns what is
// wrong, or `null`. The first prototype's fields keep their own checks (persistence/format.ts,
// buildings-check.ts).

import { BALANCE } from './config/balance.ts';
import { catalogSpec, placeableSpec } from './config/civic.ts';
import { ledgerIssue, loanIssue, monthReportIssue } from './contracts.ts';
import { labelGrids } from './sim/power-grid.ts';
import { waterField } from './sim/water-grid.ts';
import { isTaxRate } from './sim/taxes.ts';
import { maxDeclined } from './sim/developers.ts';
import type { GameState } from './state.ts';
import { fundingMax, isFundingLevel } from './state.ts';
import { DEPARTMENTS, DEVELOPER_TYPES, isDeveloperType, isMapPreset, isOrdinanceId, isZoneKey, RUIN_CAUSES, STRIKE_DEPARTMENTS, ZONE_KEYS, ZoneType, MAX_FOOTPRINT_SIDE } from './types.ts';
import { buildingFieldsIssue, type Building } from './world/buildings.ts';
import { zoneLayersIssue } from './world/density.ts';
import { wasteStoreIssue } from './world/waste-store.ts';
import { PipeCode, PowerLineCode, type World } from './world/world.ts';

/**
 * The proto-4 network layers (P4-00): `powerLine` only 0 or 1 and never under a road, a building or a zone (a line
 * lies on bare land, DECISIONS P4-D05); `pipe` only 0, 1 or 2 (none, a pipe, broken) — under anything (P4-D06).
 */
export function networkLayersIssue(world: World): string | null {
  const { powerLine, pipe, road, building, zone } = world;
  for (let i = 0; i < powerLine.length; i++) {
    const line = powerLine[i]!;
    if (line > PowerLineCode.Line) return `powerLine[${i}]: expected 0 or 1`;
    if (line !== PowerLineCode.None && (road[i] !== 0 || building[i] !== 0 || zone[i] !== 0)) return `powerLine[${i}]: a power line lies only on bare land`;
    if (pipe[i]! > PipeCode.Broken) return `pipe[${i}]: expected 0, 1 or 2`;
  }
  return null;
}

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Exactly `keys`, no other key: what is wrong, or `null`. */
function keysIssue(record: Record<string, unknown>, keys: readonly string[]): string | null {
  const extra = Object.keys(record).find((k) => !keys.includes(k));
  if (extra !== undefined) return `${extra}: unexpected key`;
  const missing = keys.find((k) => !Object.hasOwn(record, k));
  return missing === undefined ? null : `${missing}: missing`;
}

/**
 * Footprint and stage by class (ARCHITECTURE §1): R/C/I stand on a lot up to 8×8 at a stage of their zone (P5-02: R, C
 * 1–8, I 1–3, a farm 1); utilities
 * and civic buildings have the catalog footprint and stage 1. The developer (proto-5, P5-00): a type of the building's
 * own zone for R/C/I and `none` for every other kind; the wealth levels it dropped (P5-03) no more than the types richer
 * than it (`maxDeclined`). Which types a density allows is growth's rule (P5-03: `allowedTypes`), not the record's — the
 * density brush may change a lot under a standing building, which keeps its type as it keeps its stage (DECISIONS
 * P5-D21). Then the defaulted fields: their bounds,
 * and what the kind allows — its own funding only with `buildingFunding`, a fleet only with a
 * `fleetShare`, an output only on a station that makes it from waste (the waste-to-energy plant).
 */
export function buildingIssue(b: Building): string | null {
  const spec = catalogSpec(b.kind);
  if (isZoneKey(b.kind)) {
    if (b.w > MAX_FOOTPRINT_SIDE || b.h > MAX_FOOTPRINT_SIDE) return `an R/C/I lot is at most ${MAX_FOOTPRINT_SIDE}×${MAX_FOOTPRINT_SIDE}`;
    if (b.stage > BALANCE.stages.max[b.kind]) return `a ${b.kind} building is stage 1..${BALANCE.stages.max[b.kind]}`;
    if (!isDeveloperType(b.developer) || BALANCE.developers.types[b.developer].zone !== b.kind) return `developer: a ${b.kind} building has a developer type of its zone`;
    if (b.developer === 'IA' && b.stage !== 1) return 'a farm has stage 1';
    const most = maxDeclined(b.developer);
    if (b.declined > most) return `declined: a ${b.developer} building has dropped at most ${most} wealth levels`;
  } else {
    const s = placeableSpec(b.kind);
    // A beach may be turned to face water west or east (P5-01, AP-58).
    const turned = b.kind === 'beach' && b.w === s.h && b.h === s.w;
    if ((b.w !== s.w || b.h !== s.h) && !turned) return `a ${b.kind} is ${s.w}×${s.h}`;
    if (b.stage !== 1) return `a ${b.kind} has stage 1`;
    if (b.developer !== 'none') return `developer: a ${b.kind} has none`;
    if (b.declined !== 0) return `declined: a ${b.kind} has no wealth (0)`;
  }
  const fields = buildingFieldsIssue(b);
  if (fields) return fields;
  const neutral = BALANCE.buildingFunding.default;
  if (!spec?.buildingFunding && b.funding !== neutral) return `funding: a ${b.kind} has no funding of its own (${neutral})`;
  if (!(spec && spec.fleetShare > 0) && b.fleetFunding !== neutral) return `fleetFunding: a ${b.kind} has no buses or ambulances (${neutral})`;
  const most = spec?.class === 'civic' && spec.output ? spec.output.amount : 0;
  if (b.output > most) return most === 0 ? `output: a ${b.kind} makes no output from waste` : `output: at most ${most}`;
  // Proto-4 (P4-00): wear only on kinds with a life; a placed building abandoned only as a ruin, exploded only if
  // its kind explodes; R/C/I decline, burn or sink (DECISIONS P4-D02 answers 2б, 3в).
  if (spec?.life === null || spec === null) {
    if (b.wear !== 0) return `wear: a ${b.kind} does not wear (0)`;
  }
  if (b.abandonCause === 'explosion' && !spec?.explodes) return `abandonCause: a ${b.kind} does not explode`;
  if (spec && b.state === 'abandoned' && !RUIN_CAUSES.includes(b.abandonCause)) return `abandonCause: a ${b.kind} is abandoned only as a ruin (${RUIN_CAUSES.join(', ')})`;
  return null;
}

/** Department funding: exactly the eight departments, each a valid level. */
export function fundingIssue(funding: unknown): string | null {
  if (typeof funding !== 'object' || funding === null) return 'expected an object';
  const keys = Object.keys(funding);
  const extra = keys.find((k) => !(DEPARTMENTS as readonly string[]).includes(k));
  if (extra !== undefined) return `${extra}: not a department`;
  for (const d of DEPARTMENTS) {
    if (!isFundingLevel((funding as Record<string, unknown>)[d], d)) return `${d}: expected 0..${fundingMax(d)} in steps of ${BALANCE.funding.step}`;
  }
  return null;
}

/**
 * The money of P2-03 and P3-03: at most `loans.maxCount` loans whose outstanding amounts their schedules
 * explain, a ledger of the open month that closes at the current funds, and closed months whose cash
 * flow adds up.
 */
export function financeIssue(state: GameState): string | null {
  const { economy } = state;
  if (!Array.isArray(economy.loans)) return 'state.economy.loans: expected a list';
  const most = BALANCE.loans.maxCount;
  if (economy.loans.length > most) return `state.economy.loans: at most ${most} loans`;
  let debt = 0;
  for (let k = 0; k < economy.loans.length; k++) {
    const loan = economy.loans[k];
    if (!isPlainRecord(loan)) return `state.economy.loans[${k}]: expected a loan`;
    const keys = keysIssue(loan, ['principal', 'outstanding', 'termMonths', 'annualRateBp', 'payment', 'monthsPaid', 'takenTick']);
    if (keys) return `state.economy.loans[${k}].${keys}`;
    const issue = loanIssue(economy.loans[k]!);
    if (issue) return `state.economy.loans[${k}].${issue}`;
    if (k > 0 && economy.loans[k]!.takenTick < economy.loans[k - 1]!.takenTick) return 'state.economy.loans: in the order they were taken';
    debt += economy.loans[k]!.outstanding;
  }
  if (debt > BALANCE.loans.maxDebt) return `state.economy.loans: at most ${BALANCE.loans.maxDebt} owed`;
  if (typeof economy.ledger !== 'object' || economy.ledger === null) return 'state.economy.ledger: expected an object';
  const ledger = ledgerIssue(economy.ledger, economy.funds);
  if (ledger) return `state.economy.ledger: ${ledger}`;
  for (let k = 0; k < economy.history.length; k++) {
    const report = monthReportIssue(economy.history[k]!);
    if (report) return `state.economy.history[${k}].${report}`;
  }
  const last = economy.lastMonth ? monthReportIssue(economy.lastMonth) : null;
  return last ? `state.economy.lastMonth.${last}` : null;
}

/**
 * Proto-3 storage of the economy (ARCHITECTURE proto-3 §2): a strike entry for each department that can strike —
 * the four services and, since proto-4, power, water and waste (`STRIKE_DEPARTMENTS`; `null` or `{ untilTick }`), the tax rates and memory of each zone (rates in the tax range, a tick), and the
 * enacted ordinances — known ids, sorted, each once.
 */
export function economyV3Issue(state: GameState): string | null {
  const { strikes, taxPeak, ordinances } = state.economy;
  if (!isPlainRecord(strikes)) return 'state.economy.strikes: expected an object';
  const strikeKeys = keysIssue(strikes, STRIKE_DEPARTMENTS);
  if (strikeKeys) return `state.economy.strikes.${strikeKeys}`;
  for (const service of STRIKE_DEPARTMENTS) {
    const strike = strikes[service];
    if (strike === null) continue;
    if (!isPlainRecord(strike) || keysIssue(strike, ['untilTick']) !== null || !isUint32(strike.untilTick)) {
      return `state.economy.strikes.${service}: expected null or { untilTick }`;
    }
  }
  const { taxRates, typeDemand } = state.economy;
  const { maxTenths } = BALANCE.wealthTaxes;
  if (!isPlainRecord(taxRates)) return 'state.economy.taxRates: expected an object';
  const rateKeys = keysIssue(taxRates, DEVELOPER_TYPES);
  if (rateKeys) return `state.economy.taxRates.${rateKeys}`;
  for (const type of DEVELOPER_TYPES) {
    if (!isTaxRate(taxRates[type])) return `state.economy.taxRates.${type}: expected whole tenths of a percent 0..${maxTenths}`;
  }
  if (!isPlainRecord(taxPeak)) return 'state.economy.taxPeak: expected an object';
  const typeKeys = keysIssue(taxPeak, DEVELOPER_TYPES);
  if (typeKeys) return `state.economy.taxPeak.${typeKeys}`;
  for (const type of DEVELOPER_TYPES) {
    const peak = taxPeak[type];
    if (!isPlainRecord(peak) || keysIssue(peak, ['rate', 'untilTick']) !== null) return `state.economy.taxPeak.${type}: expected { rate, untilTick }`;
    if (!isTaxRate(peak.rate)) return `state.economy.taxPeak.${type}.rate: expected 0..${maxTenths} tenths`;
    if (!isUint32(peak.untilTick)) return `state.economy.taxPeak.${type}.untilTick: expected a whole tick`;
  }
  if (!isPlainRecord(typeDemand)) return 'state.economy.typeDemand: expected an object';
  const demandKeys = keysIssue(typeDemand, DEVELOPER_TYPES);
  if (demandKeys) return `state.economy.typeDemand.${demandKeys}`;
  const scale = BALANCE.typeDemand.scale;
  for (const type of DEVELOPER_TYPES) {
    const d = typeDemand[type];
    if (typeof d !== 'number' || !Number.isFinite(d) || Math.abs(d) > scale) return `state.economy.typeDemand.${type}: expected −${scale}..${scale}`;
  }
  if (!Array.isArray(ordinances)) return 'state.economy.ordinances: expected a list';
  for (let k = 0; k < ordinances.length; k++) {
    const id: unknown = ordinances[k];
    if (!isOrdinanceId(id)) return `state.economy.ordinances[${k}]: unknown ordinance`;
    if (k > 0 && !(id > ordinances[k - 1]!)) return 'state.economy.ordinances: sorted, each once';
  }
  return null;
}

/**
 * Everything proto-2 and proto-3 added to a state: zone/density layers, building fields, department
 * funding, loans, ledger and report rows, strikes, tax memory, ordinances, options, the incident RNG and
 * the waste store. `null` when it all holds.
 */
/**
 * The power grids (P4-01) or water networks (P4-02) of the stats: one `{ supply, demand }` of finite numbers ≥ 0 per
 * grid, and as many as the conductors (pipes and water buildings) of the world make — the tile labels are derived from
 * them on load.
 */
export function powerGridsIssue(state: GameState, key: 'powerGrids' | 'waterGrids' = 'powerGrids'): string | null {
  const grids: unknown = state.stats[key];
  if (!Array.isArray(grids)) return 'expected an array';
  for (let k = 0; k < grids.length; k++) {
    const g = grids[k] as Partial<Record<string, unknown>> | null;
    if (typeof g !== 'object' || g === null || Object.keys(g).length !== 2) return `[${k}]: expected { supply, demand }`;
    for (const key of ['supply', 'demand'] as const) {
      const v = g[key];
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) return `[${k}].${key}: expected a finite number ≥ 0`;
    }
  }
  const count = key === 'powerGrids' ? labelGrids(state.world).count : waterField(state).count;
  const what = key === 'powerGrids' ? 'the conductors of the map' : 'the pipes and water buildings of the map';
  if (grids.length !== count) return `expected ${count} grids for ${what}, got ${grids.length}`;
  return null;
}

/**
 * The terrain of the map (proto-5, P5-00): a known preset and a water level in whole metres within the height range
 * (`terrain.maxHeight`). Heights themselves are a Uint8 layer — any value is in range.
 */
export function mapTerrainIssue(state: GameState): string | null {
  const map: unknown = state.map;
  if (!isPlainRecord(map)) return 'expected { preset, waterLevel }';
  const keys = keysIssue(map, ['preset', 'waterLevel']);
  if (keys) return keys;
  if (!isMapPreset(map.preset)) return 'preset: unknown terrain preset';
  const top = BALANCE.terrain.maxHeight;
  if (typeof map.waterLevel !== 'number' || !Number.isInteger(map.waterLevel) || map.waterLevel < 0 || map.waterLevel > top) return `waterLevel: expected a whole number 0..${top}`;
  return null;
}

/**
 * Water holds no zone (a landfill included) and no building (proto-5 §1, P5-01): a road on water is a bridge, and power
 * lines and pipes may cross it (DECISIONS P5-D06).
 */
export function waterTilesIssue(state: GameState): string | null {
  const { world } = state;
  const level = state.map.waterLevel;
  for (let i = 0; i < world.elevation.length; i++) {
    if ((world.elevation[i] ?? 0) >= level) continue;
    if (world.zone[i] !== ZoneType.None) return `zone: tile ${i} is water and holds no zone`;
    if (world.building[i] !== 0) return `building: tile ${i} is water and holds no building`;
  }
  return null;
}

export function stateIssue(state: GameState): string | null {
  const terrain = mapTerrainIssue(state);
  if (terrain) return `state.map.${terrain}`;
  const wet = waterTilesIssue(state);
  if (wet) return `state.world.layers.${wet}`;
  const world = zoneLayersIssue(state.world);
  if (world) return `state.world.layers.${world}`;
  const networks = networkLayersIssue(state.world);
  if (networks) return `state.world.layers.${networks}`;
  for (const b of state.buildings) {
    const issue = buildingIssue(b);
    if (issue) return `state.buildings (id ${b.id}): ${issue}`;
  }
  const grids = powerGridsIssue(state);
  if (grids) return `state.stats.powerGrids: ${grids}`;
  const water = powerGridsIssue(state, 'waterGrids');
  if (water) return `state.stats.waterGrids: ${water}`;
  const funding = fundingIssue(state.economy.funding);
  if (funding) return `state.economy.funding: ${funding}`;
  const finance = financeIssue(state);
  if (finance) return finance;
  const economy = economyV3Issue(state);
  if (economy) return economy;
  if (typeof state.options?.localFires !== 'boolean') return 'state.options.localFires: expected a boolean';
  const rng: unknown = state.incidents?.rng;
  if (!Array.isArray(rng) || rng.length !== 4 || !rng.every(isUint32)) return 'state.incidents.rng: expected four uint32 words';
  const waste = wasteStoreIssue(state.waste, state.world);
  return waste ? `state.waste.${waste}` : null;
}
