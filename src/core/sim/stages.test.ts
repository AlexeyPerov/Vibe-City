import { describe, expect, it } from 'vitest';
import { BALANCE } from '../config/balance.ts';
import { ZONE_KEYS } from '../types.ts';
import {
  capacityOf,
  densityAllows,
  isFarm,
  lotSizes,
  maxStageOf,
  slopeStageCap,
  stageFlammability,
  stageIncomeFactor,
  stageNeedsWater,
  stageUse,
} from './stages.ts';

const ZS = BALANCE.zoneStages;

describe('stages (P5-02, GAME_DESIGN proto-5 §4)', () => {
  it('density bounds the stage: R/C low 1–3, medium up to 6, high 1–8; I low farms, medium 1–2, high up to 3', () => {
    for (const zone of ['R', 'C'] as const) {
      expect([maxStageOf(zone, 'low'), maxStageOf(zone, 'medium'), maxStageOf(zone, 'high')]).toEqual([3, 6, 8]);
      for (let s = 1; s <= 8; s++) expect(densityAllows(zone, 'high', s), `${zone} high ${s}`).toBe(true);
      expect(densityAllows(zone, 'low', 3)).toBe(true);
      expect(densityAllows(zone, 'low', 4)).toBe(false);
      expect(densityAllows(zone, 'none', 1)).toBe(false);
    }
    expect([maxStageOf('I', 'low'), maxStageOf('I', 'medium'), maxStageOf('I', 'high')]).toEqual([1, 2, 3]);
  });

  it('capacity per lot tile rises with the stage; a building holds its stage × its lot (AP-47)', () => {
    for (const zone of ZONE_KEYS) {
      const row: readonly number[] = ZS.perTile[zone];
      for (let k = 1; k < row.length; k++) expect(row[k]!, `${zone} ${k + 1}`).toBeGreaterThan(row[k - 1]!);
    }
    expect(capacityOf({ kind: 'R', stage: 1, w: 1, h: 3, developer: 'R2' })).toBe(3 * ZS.perTile.R[0]);
    expect(capacityOf({ kind: 'R', stage: 8, w: 4, h: 4, developer: 'R2' })).toBe(16 * ZS.perTile.R[7]);
    expect(capacityOf({ kind: 'I', stage: 1, w: 8, h: 8, developer: 'IA' })).toBe(64 * ZS.perTile.farm);
    // The catalog's ranges (BALANCE §10 F): a house 5–12, medium density 20–335, a stage-8 tower 1 232–6 978.
    const range = BALANCE.catalogRanges.capacity;
    expect(capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 })).toBeGreaterThanOrEqual(range.rLow[0]);
    expect(capacityOf({ kind: 'R', stage: 6, w: 3, h: 3 })).toBeLessThanOrEqual(range.rMedium[1]);
    expect(capacityOf({ kind: 'R', stage: 8, w: 3, h: 4 })).toBeGreaterThanOrEqual(range.rStage8[0]);
    expect(capacityOf({ kind: 'R', stage: 8, w: 4, h: 4 })).toBeLessThanOrEqual(range.rStage8[1]);
  });

  it('every lot of a stage fits inside a lot of the next one (a building can always grow when there is room)', () => {
    const fits = (a: readonly [number, number], b: readonly [number, number]): boolean => a[0] <= b[0] && a[1] <= b[1];
    for (const zone of ZONE_KEYS) {
      for (let s = 1; s < BALANCE.stages.max[zone]; s++) {
        for (const lot of lotSizes(zone, s)) {
          expect(lotSizes(zone, s + 1).some((next) => fits(lot, next) || (zone === 'I' && fits(lot, [next[1], next[0]]))), `${zone} ${s} ${lot}`).toBe(true);
        }
      }
    }
    // Industry reaches at most 8 deep, farms 4×4…8×8 (X22, BALANCE §10 P).
    for (let s = 1; s <= 3; s++) for (const [w, d] of lotSizes('I', s)) expect(Math.max(w, d)).toBeLessThanOrEqual(BALANCE.catalogRanges.lots.industryDepth);
    expect(lotSizes('I', 1, true).every(([w, d]) => w >= 4 && d >= 4 && w <= 8 && d <= 8)).toBe(true);
  });

  it('water by developer type (X38): R2 and Cs2 from stage 4, IM from 2, a farm never', () => {
    expect([1, 2, 3, 4].map((stage) => stageNeedsWater({ kind: 'R', stage: stage as 1, developer: 'R2' }))).toEqual([false, false, false, true]);
    expect([1, 2].map((stage) => stageNeedsWater({ kind: 'I', stage: stage as 1, developer: 'IM' }))).toEqual([false, true]);
    expect(stageNeedsWater({ kind: 'I', stage: 1, developer: 'IA' })).toBe(false);
    expect(isFarm({ kind: 'I', developer: 'IA' })).toBe(true);
    // Draws water only when it needs it; power from stage 1, at least 1 MWh.
    expect(stageUse({ kind: 'R', stage: 3, w: 1, h: 3, developer: 'R2' }, 'water')).toBe(0);
    expect(stageUse({ kind: 'R', stage: 4, w: 2, h: 3, developer: 'R2' }, 'water')).toBeGreaterThan(0);
    expect(stageUse({ kind: 'R', stage: 1, w: 1, h: 1, developer: 'R2' }, 'power')).toBe(1);
  });

  it('slope (AP-43): over 6 m no lot, over 4 m R/C up to stage 5, I up to 2', () => {
    expect(slopeStageCap('R', 4)).toBe(8);
    expect(slopeStageCap('R', 5)).toBe(5);
    expect(slopeStageCap('I', 6)).toBe(2);
    expect(slopeStageCap('C', 7)).toBe(0);
  });

  it('income factor falls with the stage; flammability by developer type', () => {
    expect(stageIncomeFactor({ kind: 'R', stage: 1, developer: 'R2' })).toBe(1);
    expect(stageIncomeFactor({ kind: 'R', stage: 8, developer: 'R2' })).toBeLessThan(stageIncomeFactor({ kind: 'R', stage: 4, developer: 'R2' }));
    expect(stageFlammability({ kind: 'I', developer: 'IM' })).toBe(BALANCE.byType.flammability.IM);
    expect(stageFlammability({ kind: 'I', developer: 'IA' })).toBe(BALANCE.byType.flammability.IA);
  });
});
