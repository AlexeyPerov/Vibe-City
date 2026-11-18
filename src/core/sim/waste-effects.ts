// What waste does to its surroundings (GAME_DESIGN proto-2 §5.1, §5.3), as plain data for P2-06 to
// wire into pollution, desirability, health and fire risk: street backlog pressure of a building,
// pollution sources of working incinerators and filled landfill tiles, and the local nuisance of
// landfill zoning. Pure functions of the state, never saved; none of them is applied by P2-05.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, placeableSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { ZoneType, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { wastePlants } from './waste.ts';

const W = BALANCE.waste;

/**
 * Penalties of a street backlog of `waste` units on its building (§5.1): the first `freePerBuilding`
 * units are harmless, every unit above costs desirability and health and adds fire risk, each capped.
 * Desirability and health are ≤ 0, fire risk ≥ 0; whole points.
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
    desirability: excess === 0 ? 0 : Math.max(s.desirabilityMax, excess * s.desirabilityPer),
    health: excess === 0 ? 0 : Math.max(s.healthMax, excess * s.healthPer),
    fireRisk: Math.min(s.fireRiskMax, excess * s.fireRiskPer),
  };
}

/**
 * A pollution source of the waste system, shaped like the sources of `sim/fields.ts`: strength at the
 * footprint centre falling linearly to 0 at `radius` (Euclidean tiles).
 */
export interface WastePollutionSource {
  x: number;
  y: number;
  w: number;
  h: number;
  strength: number;
  radius: number;
}

/**
 * What a working waste-to-energy plant emits while it burns: its catalog `pollution` (the SC4 air
 * through the proto-3 bridge until P3-08), as `wastePollutionSources` stamps it.
 */
export const BURNER_POLLUTION: { readonly strength: number; readonly radius: number } = placeableSpec('waste_to_energy').pollution ?? {
  strength: 0,
  radius: 0,
};

/**
 * Pollution of waste handling (§5.2–§5.3), burning plants first (id order), then landfill tiles (tile
 * order): a working waste-to-energy plant emits `BURNER_POLLUTION`; a landfill tile emits `strengthFull`
 * scaled by its fill (stored / capacity), nothing when empty. Recycling does not pollute (until P3-08).
 */
export function wastePollutionSources(state: GameState): WastePollutionSource[] {
  const out: WastePollutionSource[] = [];
  for (const p of wastePlants(state)) {
    const source = catalogSpec(p.b.kind)?.pollution;
    if (!p.working || !source) continue;
    out.push({ x: p.b.x, y: p.b.y, w: p.b.w, h: p.b.h, strength: source.strength, radius: source.radius });
  }
  const { width } = state.world;
  const { capacityPerTile, pollution } = W.landfill;
  for (const cell of state.waste.landfill) {
    if (cell.stored === 0) continue;
    const fill = Math.min(1, cell.stored / capacityPerTile);
    out.push({ x: cell.tile % width, y: Math.floor(cell.tile / width), w: 1, h: 1, strength: pollution.strengthFull * fill, radius: pollution.radius });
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
