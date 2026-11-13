// Consistency checks of the proto-2 parts of a GameState (P2-00): explicit bounds the loader applies
// to every save and tests apply to every state they build. Each returns what is wrong, or `null`.
// The v1 fields keep their own checks (persistence/format.ts, buildings-check.ts).

import { placeableSpec } from './config/civic.ts';
import { ledgerIssue, loanIssue, monthReportIssue } from './contracts.ts';
import type { GameState } from './state.ts';
import { isFundingLevel } from './state.ts';
import { DEPARTMENTS, isZoneKey } from './types.ts';
import { proto2FieldsIssue, type Building } from './world/buildings.ts';
import { zoneLayersIssue } from './world/density.ts';
import { wasteStoreIssue } from './world/waste-store.ts';

function isUint32(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 0xffff_ffff;
}

/**
 * Footprint and stage by class (ARCHITECTURE proto-2 §1): R/C/I are 1×1 or a merged 2×2 of stage 3;
 * utilities and civic buildings have the catalog footprint and level 1. Plus the proto-2 field bounds.
 */
export function buildingIssue(b: Building): string | null {
  if (isZoneKey(b.kind)) {
    if (b.w !== b.h) return 'an R/C/I footprint is 1×1 or 2×2';
    if (b.w === 2 && b.level !== 3) return 'a 2×2 R/C/I building is stage 3';
  } else {
    const spec = placeableSpec(b.kind);
    if (b.w !== spec.w || b.h !== spec.h) return `a ${b.kind} is ${spec.w}×${spec.h}`;
    if (b.level !== 1) return `a ${b.kind} has level 1`;
  }
  return proto2FieldsIssue(b);
}

/** Department funding: exactly the six departments, each a valid level. */
export function fundingIssue(funding: unknown): string | null {
  if (typeof funding !== 'object' || funding === null) return 'expected an object';
  const keys = Object.keys(funding);
  const extra = keys.find((k) => !(DEPARTMENTS as readonly string[]).includes(k));
  if (extra !== undefined) return `${extra}: not a department`;
  for (const d of DEPARTMENTS) {
    if (!isFundingLevel((funding as Record<string, unknown>)[d])) return `${d}: expected 0..100 in steps of 5`;
  }
  return null;
}

/**
 * The money of P2-03: a loan whose outstanding amount its schedule explains, a ledger of the open month
 * that closes at the current funds, and closed months whose cash flow adds up.
 */
export function financeIssue(state: GameState): string | null {
  const { economy } = state;
  if (economy.loan !== null) {
    if (typeof economy.loan !== 'object') return 'state.economy.loan: expected an object or null';
    const loan = loanIssue(economy.loan);
    if (loan) return `state.economy.loan.${loan}`;
  }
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
 * Everything proto-2 added to a state: zone/density layers, building fields, funding, loan, ledger and
 * report rows, options, the incident RNG, the adaptation window and the waste store. `null` when it all holds.
 */
export function proto2StateIssue(state: GameState): string | null {
  const world = zoneLayersIssue(state.world);
  if (world) return `state.world.layers.${world}`;
  for (const b of state.buildings) {
    const issue = buildingIssue(b);
    if (issue) return `state.buildings (id ${b.id}): ${issue}`;
  }
  const funding = fundingIssue(state.economy.funding);
  if (funding) return `state.economy.funding: ${funding}`;
  const finance = financeIssue(state);
  if (finance) return finance;
  if (typeof state.options?.localFires !== 'boolean') return 'state.options.localFires: expected a boolean';
  const rng: unknown = state.incidents?.rng;
  if (!Array.isArray(rng) || rng.length !== 4 || !rng.every(isUint32)) return 'state.incidents.rng: expected four uint32 words';
  const { adaptation } = state;
  if (adaptation !== null) {
    if (typeof adaptation !== 'object' || Object.keys(adaptation).length !== 2) return 'state.adaptation: expected { startTick, endTick }';
    if (!isUint32(adaptation.startTick) || !isUint32(adaptation.endTick) || adaptation.endTick <= adaptation.startTick) {
      return 'state.adaptation: expected whole ticks with startTick < endTick';
    }
  }
  const waste = wasteStoreIssue(state.waste, state.world);
  return waste ? `state.waste.${waste}` : null;
}
