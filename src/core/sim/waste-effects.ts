// What waste does to its surroundings (GAME_DESIGN proto-2 §5.1, §5.3), as plain data for P2-06 to
// wire into pollution, desirability, health and fire risk: street backlog pressure of a building, air
// sources of working waste plants and filled landfill tiles (proto-3 P3-08: SC4 `air` of the plants, air.ts
// sums them), and the local nuisance of landfill zoning. Pure functions of the state, never saved. P3-09
// replaces these inputs with SC4's (landfills without air, the NIMBY of a landfill).

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, placeableSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { ZoneType, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { garbageTerm } from './desirability-curves.ts';
import { wastePlants } from './waste.ts';

const W = BALANCE.waste;

/**
 * Penalties of a street backlog of `waste` units on its building (§5.1): the first `freePerBuilding`
 * units are harmless, every unit above costs desirability and health and adds fire risk, each capped.
 * Desirability and health are ≤ 0, fire risk ≥ 0. Desirability is the garbage term of a home lot with this
 * backlog (`garbageTerm`, proto-3 P3-08: down to −50 from 20 units above the harmless ones); the district
 * mean of the excess is what desirability reads (social-field.ts).
 */
export interface StreetWastePressure {
  /** Units above the free threshold. */
  excess: number;
  desirability: number;
  health: number;
  fireRisk: number;
}

export function streetWastePressure(waste: number): StreetWastePressure {
  const s = W.street;
  const excess = Math.max(0, waste - s.freePerBuilding);
  return {
    excess,
    desirability: garbageTerm('R', excess),
    health: excess === 0 ? 0 : Math.max(s.healthMax, excess * s.healthPer),
    fireRisk: Math.min(s.fireRiskMax, excess * s.fireRiskPer),
  };
}

/**
 * An air source of the waste system (GAME_DESIGN proto-3 §8, air.ts): its full strength on the footprint, falling
 * linearly to 0 at `radius` tiles from the footprint's edge. `landfill`: a landfill tile (the `landfillAir`
 * ordinance scales those).
 */
export interface WastePollutionSource {
  x: number;
  y: number;
  w: number;
  h: number;
  strength: number;
  radius: number;
  landfill: boolean;
}

/** What the waste-to-energy plant emits while it burns: its SC4 `air` (BALANCE §14, §16 P: 250 / 20). */
export const BURNER_POLLUTION: { readonly strength: number; readonly radius: number } = placeableSpec('waste_to_energy').air ?? {
  strength: 0,
  radius: 0,
};

/**
 * Air of waste handling, plants first (id order), then landfill tiles (tile order): a working recycling centre or
 * waste-to-energy plant emits its catalog SC4 `air` (P3-08: recycling 4 / 3, the plant 250 / 20); a landfill tile
 * emits `strengthFull` scaled by its fill (stored / capacity), nothing when empty — proto-2's until P3-09 removes
 * it (X39: SC4 landfills have no air pollution). The input P3-09 replaces.
 */
export function wastePollutionSources(state: GameState): WastePollutionSource[] {
  const out: WastePollutionSource[] = [];
  for (const p of wastePlants(state)) {
    const air = catalogSpec(p.b.kind)?.air;
    if (!p.working || !air) continue;
    out.push({ x: p.b.x, y: p.b.y, w: p.b.w, h: p.b.h, strength: air.strength, radius: air.radius, landfill: false });
  }
  const { width } = state.world;
  const { capacityPerTile, pollution } = W.landfill;
  for (const cell of state.waste.landfill) {
    if (cell.stored === 0) continue;
    const fill = Math.min(1, cell.stored / capacityPerTile);
    out.push({
      x: cell.tile % width,
      y: Math.floor(cell.tile / width),
      w: 1,
      h: 1,
      strength: pollution.strengthFull * fill,
      radius: pollution.radius,
      landfill: true,
    });
  }
  return out;
}

/**
 * The local nuisance of landfill zoning on nearby R/C desirability (§5.3): every landfill tile, empty
 * or not, with the radius and the penalty (≤ 0) at the tile. Dezoning a tile removes it.
 */
export interface LandfillNuisance {
  tiles: TileIndex[];
  radius: number;
  penalty: number;
}

export function landfillNuisance(state: GameState): LandfillNuisance {
  const { zone } = state.world;
  const tiles: TileIndex[] = [];
  for (let i = 0; i < zone.length; i++) if (zone[i] === ZoneType.Landfill) tiles.push(i);
  return { tiles, radius: W.landfill.desirability.radius, penalty: W.landfill.desirability.penalty };
}

/** Buildings whose street backlog is above the free threshold, in id order: the "street waste" problem. */
export function buildingsOverWasteThreshold(state: GameState): Building[] {
  return state.buildings.filter((b) => b.waste > W.street.freePerBuilding);
}
