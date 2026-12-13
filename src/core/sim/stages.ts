// Stages of growing buildings (P5-02; GAME_DESIGN proto-5 §3, §4): which stages a lot's density allows, what a stage
// holds and draws, which lot sizes it takes, what water and slope allow. One place for the rules, the simulation, the
// inspector and the autoplayer: every reader of a building's stage asks here (proto-4's `{1, 2, 3, big}` rows are gone).

import { BALANCE } from '../config/balance.ts';
import type { Density, ZoneDensity, ZoneKey } from '../types.ts';
import { bridgeDeveloperOf, type Building } from '../world/buildings.ts';

const ZS = BALANCE.zoneStages;
const SF = BALANCE.stageFigures;

/**
 * What the stage rules read of a building; without a `developer` (a planned building priced before it exists) the
 * zone's bridge type (`bridgeDeveloperOf`).
 */
export type StagedBuilding = Pick<Building, 'kind' | 'stage' | 'w' | 'h'> & Partial<Pick<Building, 'developer'>>;

/** A farm: an I building of the agriculture type (IA) — no stages, on I low density (GAME_DESIGN proto-5 §3). */
export function isFarm(b: Pick<Building, 'kind'> & Partial<Pick<Building, 'developer'>>): boolean {
  return b.kind === 'I' && b.developer === 'IA';
}

/** Highest stage of `zone` (R, C 8; I 3). */
export function topStage(zone: ZoneKey): number {
  return BALANCE.stages.max[zone];
}

/** The stages a lot of `density` allows, `[lowest, highest]` (`stages.bands`); a denser zone allows smaller stages too. */
export function stageBand(zone: ZoneKey, density: Density): readonly [number, number] | null {
  return density === 'none' ? null : BALANCE.stages.bands[zone][density];
}

/** The highest stage a lot of `density` allows (0 for none): the bound of growth (bridge P5-D17: stages open by density). */
export function maxStageOf(zone: ZoneKey, density: Density): number {
  return stageBand(zone, density)?.[1] ?? 0;
}

/** Whether a lot of `density` may hold a building of `stage`: any stage up to the density's highest. */
export function densityAllows(zone: ZoneKey, density: Density, stage: number): boolean {
  return stage >= 1 && stage <= maxStageOf(zone, density);
}

/** The lowest density that allows `stage` of `zone`. */
export function densityFor(zone: ZoneKey, stage: number): ZoneDensity {
  for (const d of ['low', 'medium', 'high'] as const) if (maxStageOf(zone, d) >= stage) return d;
  return 'high';
}

/** Residents (R) or jobs (C, I) a lot tile holds at `stage` (AP-47); a farm's tile one job. */
export function perTileOf(b: Omit<StagedBuilding, 'w' | 'h'>): number {
  if (b.kind !== 'R' && b.kind !== 'C' && b.kind !== 'I') return 0;
  if (isFarm(b)) return ZS.perTile.farm;
  const row: readonly number[] = ZS.perTile[b.kind];
  return row[Math.min(row.length, Math.max(1, b.stage)) - 1] ?? 0;
}

/** Residents (R) or jobs (C, I) a finished, occupied building holds: its stage's figure a tile × its lot (AP-47). */
export function capacityOf(b: StagedBuilding): number {
  return perTileOf(b) * b.w * b.h;
}

/** Lot sizes `[width along the road, depth]` a building of `stage` takes, in the order growth tries them (AP-46). */
export function lotSizes(zone: ZoneKey, stage: number, farm = false): readonly (readonly [number, number])[] {
  if (farm) return ZS.lots.farm;
  const rows: readonly (readonly (readonly [number, number])[])[] = ZS.lots[zone];
  return rows[Math.min(rows.length, Math.max(1, stage)) - 1] ?? [];
}

/** Months a building of `zone` needs since it appeared to reach `stage`. */
export function stageMinAge(zone: ZoneKey, stage: number): number {
  return ZS.minAge[zone][stage - 1] ?? Infinity;
}

/** Desirability a lot of `zone` needs for `stage` (bridge until P5-03). */
export function stageDesirability(zone: ZoneKey, stage: number): number {
  return ZS.desirability[zone][stage - 1] ?? Infinity;
}

/**
 * Whether a building of this developer and stage needs water (X38, BALANCE §10 P): above its type's `dryStage`; a farm
 * (dryStage `null`) never, a type with dryStage 0 from stage 1.
 */
export function stageNeedsWater(b: Omit<StagedBuilding, 'w' | 'h'>): boolean {
  const developer = b.developer ?? bridgeDeveloperOf(b.kind);
  if (developer === 'none') return false;
  const dry = BALANCE.developers.types[developer].dryStage;
  return dry !== null && b.stage > dry;
}

/** The highest stage a lot rising `rise` metres allows (AP-43): none over 6 m, R/C 5 and I 2 over 4 m. */
export function slopeStageCap(zone: ZoneKey, rise: number): number {
  const { lot, lotStageFrom, lotStageMax } = BALANCE.terrain.slope;
  if (rise > lot) return 0;
  return rise > lotStageFrom ? lotStageMax[zone] : topStage(zone);
}

/** Index of `stage` in a stage row of `zone` (R, C 0..7; I 0..2). */
function row(zone: ZoneKey, stage: number): number {
  return Math.min(topStage(zone), Math.max(1, stage)) - 1;
}

/** Power (MWh) or water (m³) an active building draws a month before ordinances (AP-57): capacity × the rate. */
export function stageUse(b: StagedBuilding, resource: 'power' | 'water'): number {
  if (b.kind !== 'R' && b.kind !== 'C' && b.kind !== 'I') return 0;
  const units = capacityOf(b) * SF.use[resource][b.kind];
  if (resource === 'power') return Math.max(1, Math.round(units));
  return stageNeedsWater(b) ? Math.round(units) : 0;
}

/** Air pollution source of an active building (AP-57): strength and radius by stage; a farm none. */
export function stageAir(b: StagedBuilding): { strength: number; radius: number } {
  if ((b.kind !== 'R' && b.kind !== 'C' && b.kind !== 'I') || isFarm(b)) return { strength: 0, radius: 0 };
  const t = SF.air[b.kind];
  const k = row(b.kind, b.stage);
  return { strength: t.strength[k] ?? 0, radius: t.radius[k] ?? 0 };
}

/** Water pollution source of an active building (AP-57): by stage, a farm `byType.farmWaterPollution`. */
export function stageWaterPollution(b: StagedBuilding): { strength: number; edge: number; radius: number } {
  if (b.kind !== 'R' && b.kind !== 'C' && b.kind !== 'I') return { strength: 0, edge: 0, radius: 0 };
  if (isFarm(b)) return { ...BALANCE.byType.farmWaterPollution, edge: 0 };
  const t = SF.water[b.kind];
  const k = row(b.kind, b.stage);
  return { strength: t.strength[k] ?? 0, edge: 0, radius: t.radius[k] ?? 0 };
}

/** Factor of `taxes.incomePerUnit` a resident or job of this stage pays (AP-02, bridge to P5-06). */
export function stageIncomeFactor(b: Omit<StagedBuilding, 'w' | 'h'>): number {
  if (b.kind !== 'R' && b.kind !== 'C' && b.kind !== 'I') return 0;
  if (isFarm(b)) return SF.income.farm;
  return SF.income[b.kind][row(b.kind, b.stage)] ?? 0;
}

/** Flammability of an R/C/I building by its developer type (research 05, `byType.flammability`). */
export function stageFlammability(b: Pick<Building, 'kind'> & Partial<Pick<Building, 'developer'>>): number {
  const developer = b.developer ?? bridgeDeveloperOf(b.kind);
  return developer === 'none' ? 0 : BALANCE.byType.flammability[developer];
}

/** Counts by stage, index 0 = stage 1 (`MAX_STAGE` entries). */
export function emptyStageRow(): number[] {
  return [0, 0, 0, 0, 0, 0, 0, 0];
}
