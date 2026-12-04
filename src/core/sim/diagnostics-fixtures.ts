// A town with one of each diagnosable problem (P2-11 tests, not used by the game): the city summary,
// the maps, the inspector and the alerts are checked against independent counts on it.
//
// 32×32, highway on row 4, a power plant and a water pump at its right end, a street down column 10.
// - clinic (`hospital`) at (11, 6), health funded at 10% (50 places) with its ambulances at 60% (radius
//   14.4, P3-07): the 20 houses next to it ask for more than it has (`over_capacity`); 6 houses further
//   south (rows 24–29, 17.5 tiles and more from its centre) are beyond its radius (`out_of_range`);
// - school at (24, 20) with its own funding at 0%: `unfunded` (proto-3 P3-07: schools work without a road),
//   every house within its catalog radius (24) is `not_working`;
// - park at (24, 24), 14 tiles from any road: `no_road`;
// - police station at (6, 6) with police funded at 0%: `unfunded` — its field would reach every house
//   (radius 24), so none has police (proto-3 P3-05: police has no places, the clinic took its place
//   as the overloaded facility);
// - no fire station: every house is out of reach of one;
// - four landfill tiles (8–9, 20–21), all full, and the 6 southern houses with 12 units of street waste.

import { BALANCE } from '../config/balance.ts';
import { placeableSpec } from '../config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding, wire } from '../rules/test-helpers.ts';
import type { GameState } from '../state.ts';
import { ZoneType, type CivicKind } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { setZone } from '../world/density.ts';
import { computeStats } from './economy.ts';
import { lot, roadColumn } from './growth-fixtures.ts';
import { recomputeUtilities } from './utilities.ts';
import { applyDepartmentFunding } from '../rules/cmd-finance.ts';

export interface TroubleTown {
  state: GameState;
  /** The police station, unfunded. */
  police: Building;
  /** The school, its own funding at 0%. */
  school: Building;
  /** A park without a road. */
  park: Building;
  /** The clinic, at its limit. */
  hospital: Building;
  /** The 20 houses by the clinic (rows 9–18, columns 8 and 12). */
  near: Building[];
  /** The 6 houses in rows 24–29 (column 12), with street waste. */
  far: Building[];
  landfillTiles: number[];
}

export function civic(state: GameState, kind: CivicKind, x: number, y: number): Building {
  const { w, h } = placeableSpec(kind);
  return stampBuilding(state, { kind, x, y, w, h });
}

export function troubleTown(): TroubleTown {
  const state = blankGame();
  stampBuilding(state, { kind: 'coal_plant', x: 26, y: HIGHWAY_ROW - 4, w: 4, h: 4 });
  stampBuilding(state, { kind: 'water_pump', x: 30, y: HIGHWAY_ROW - 1 });
  roadColumn(state, 10, HIGHWAY_ROW + 1, 31);
  const hospital = civic(state, 'clinic', 11, 6);
  const school = civic(state, 'primary_school', 24, 20);
  const park = civic(state, 'park', 24, 24);
  const police = civic(state, 'police_station', 6, 6);
  const near: Building[] = [];
  for (let y = 9; y <= 18; y++) for (const x of [8, 12]) near.push(lot(state, x, y, { stage: 3 }));
  const far: Building[] = [];
  for (let y = 24; y <= 29; y++) far.push(lot(state, 12, y, { stage: 3, waste: 12 }));
  const landfillTiles: number[] = [];
  for (const [x, y] of [[8, 20], [9, 20], [8, 21], [9, 21]] as const) {
    const i = y * state.world.width + x;
    setZone(state.world, i, ZoneType.Landfill);
    landfillTiles.push(i);
  }
  state.waste.landfill = landfillTiles
    .slice()
    .sort((a, b) => a - b)
    .map((tile) => ({ tile, stored: BALANCE.sanitation.landfill.capacityPerTile, remainder: 0 }));
  applyDepartmentFunding(state, 'health', 10);
  hospital.fleetFunding = 60;
  applyDepartmentFunding(state, 'police', 0);
  school.funding = 0;
  // P4-01: power goes by lines, buildings and zones, not along the road: lines join the plant to the town; the
  // school stays off every grid, as it stays off the road.
  wire(state, [school]);
  state.stats = { ...state.stats, ...computeStats(state) };
  return { state, police, school, park, hospital, near, far, landfillTiles };
}
