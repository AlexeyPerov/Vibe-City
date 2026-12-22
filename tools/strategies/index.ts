// Autoplayer strategies (T16): presets of the block planner. `reasonable` is the GAME_DESIGN §10
// baseline; the others change one decision to show its consequence.

import type { PerZone } from '../../src/core/state.ts';
import type { Strategy } from '../autoplayer.ts';
import { PlannerStrategy, REASONABLE, type PlannerOptions } from './planner.ts';

const PRESETS = {
  reasonable: REASONABLE,
  'high-tax': {
    ...REASONABLE,
    name: 'high-tax',
    description: 'reasonable, taxes 15%',
    taxes: { R: 15, C: 15, I: 15 },
  },
  'zero-tax': {
    ...REASONABLE,
    name: 'zero-tax',
    description: 'reasonable, taxes 0%',
    taxes: { R: 0, C: 0, I: 0 },
  },
  'no-power': {
    ...REASONABLE,
    name: 'no-power',
    description: 'reasonable without power plants (and so without water pumps)',
    power: null,
    water: null,
  },
  'no-water': {
    ...REASONABLE,
    name: 'no-water',
    description: 'reasonable without water pumps',
    water: null,
  },
  disconnected: {
    ...REASONABLE,
    name: 'disconnected',
    description: 'blocks whose streets never reach the highway',
    connected: false,
    minRing: 2,
  },
  'overzone-c': {
    ...REASONABLE,
    name: 'overzone-c',
    description: 'reasonable with twice as much commerce as housing (R:C:I = 30:60:10)',
    shares: { R: 0.3, C: 0.6, I: 0.1 },
    startBlocks: ['R', 'C', 'C', 'R', 'C', 'C', 'I', 'R', 'C', 'C'],
  },
  'no-fire': {
    ...REASONABLE,
    name: 'no-fire',
    description: 'reasonable without fire stations (the fire target of PLAN §6)',
    services: { ...REASONABLE.services!, skip: ['fire'] },
  },
  'industry-next-to-homes': {
    ...REASONABLE,
    name: 'industry-next-to-homes',
    description: 'reasonable, homes placed right across the street from industry',
    placement: 'industry-next-to-homes',
  },
  stress: {
    ...REASONABLE,
    name: 'stress',
    description: 'reasonable, but zones every block high as fast as the budget allows, with waste plants (stress cities)',
    // Power at once: high zoning (P2-01) costs 4× the first prototype's price, and a town that spent
    // its start money on blocks first never saved up for a plant.
    power: { fromMonth: 0, spareShare: 0.2 },
    water: { fromMonth: 6, spareShare: 0.2 },
    earlyDensity: 'high',
    // Many waste flows for the performance cities: plants as soon as the budget carries them; services
    // never hold zoning back (the city grows first).
    waste: { ...REASONABLE.waste!, recyclingFrom: 8000, wasteToEnergyFrom: 12000 },
    services: { ...REASONABLE.services!, saveFrom: Number.MAX_SAFE_INTEGER },
    expandDemand: -100,
    minFreeLots: Number.MAX_SAFE_INTEGER,
    maxExpansionsPerDecision: 3,
  },
  demo: {
    ...REASONABLE,
    name: 'demo',
    description:
      'reasonable, plus a recycling center from 4 000 residents, a waste-to-energy plant from 6 000 (on a loan if need be), ' +
      'two plazas a civic block, homes from the third ring medium, a water treatment plant, power and water at 95 % ' +
      'in year 11 (the demo city)',
    waste: { ...REASONABLE.waste!, recyclingFrom: 4000, wasteToEnergyFrom: 6000, borrow: true },
    parks: { fromPopulation: 2500, perCivicBlock: 2, spare: 1000 },
    suburbs: { fromRing: 3, density: 'medium' },
    // Proto-4 (P4-08): a treatment plant sooner than the reasonable player's, and power and water at 95 % in the last
    // year of its eleven (no sparks, bursts or lost repairs; a utility strike 0.1 % a month).
    networks: { ...REASONABLE.networks!, treatment: { homesAbove: 25, pumpsAbove: 160 }, departments: { level: 95, fromMonth: 120 } },
  },
  'low-density': {
    ...REASONABLE,
    name: 'low-density',
    description: 'reasonable, but every block zoned low (stage 1 only) and never raised',
    density: 'low',
    earlyDensity: 'low',
    upzone: false,
  },
  'no-parks': {
    ...REASONABLE,
    name: 'no-parks',
    description: 'reasonable without parks or plazas (the demand caps of homes stay where they start, P5-04)',
    parks: null,
    caps: null,
  },
  starter: {
    ...REASONABLE,
    name: 'starter',
    description: 'reasonable with power and water from the first month, zoned high (small towns for e2e)',
    power: { fromMonth: 0, spareShare: 0.2 },
    water: { fromMonth: 0, spareShare: 0.2 },
    earlyDensity: 'high',
  },
} satisfies Record<string, PlannerOptions>;

export type StrategyName = keyof typeof PRESETS;
export const STRATEGY_NAMES = Object.keys(PRESETS) as StrategyName[];

export function isStrategyName(name: string): name is StrategyName {
  return Object.hasOwn(PRESETS, name);
}

export interface StrategyOverrides {
  /** Tax rates instead of the preset's. */
  taxes?: PerZone<number>;
}

export function createStrategy(name: StrategyName, overrides: StrategyOverrides = {}): Strategy {
  const preset: PlannerOptions = PRESETS[name];
  return new PlannerStrategy({ ...preset, ...(overrides.taxes ? { taxes: overrides.taxes } : {}) });
}

export function strategyDescription(name: StrategyName): string {
  return PRESETS[name].description;
}
