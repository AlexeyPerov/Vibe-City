// What waste does to its surroundings (GAME_DESIGN proto-3 §8, §13; proto-2 §5.1), as plain data for the fields:
// street backlog pressure of a building (desirability, health, fire risk), the air of working waste plants (SC4 `air`,
// air.ts sums them) and the NIMBY of landfill zoning on R and C desirability (P3-09: SC4's −100 within 32, BALANCE
// §13 P). Landfills have no air or water pollution (X39). Pure functions of the state, never saved.

import { BALANCE } from '../config/balance.ts';
import { catalogSpec, placeableSpec } from '../config/civic.ts';
import type { GameState } from '../state.ts';
import { ZoneType, type TileIndex } from '../types.ts';
import type { Building } from '../world/buildings.ts';
import { garbageTerm } from './desirability-curves.ts';
import { edgeFalloff } from './edge-field.ts';
import { wastePlants } from './waste.ts';

const W = BALANCE.waste;
const NIMBY = BALANCE.sanitation.landfill.nimby;

/**
 * Penalties of a street backlog of `waste` units on its building (§5.1): the first `freePerBuilding`
 * units are harmless, every unit above costs desirability and health and adds fire risk, each capped.
 * Desirability and health are ≤ 0, fire risk ≥ 0. Desirability is the garbage term of a home lot with this
 * backlog (`garbageTerm`, proto-3 P3-08: down to −50 from 20 units above the harmless ones) — what the tiles of the
 * building get (P3-09: by the amount at the building, not by radius).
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
 * linearly to 0 at `radius` tiles from the footprint's edge.
 */
export interface WastePollutionSource {
  x: number;
  y: number;
  w: number;
  h: number;
  strength: number;
  radius: number;
}

/** What the waste-to-energy plant emits while it works: its SC4 `air` (BALANCE §14, §16 P: 250 / 20). */
export const BURNER_POLLUTION: { readonly strength: number; readonly radius: number } = placeableSpec('waste_to_energy').air ?? {
  strength: 0,
  radius: 0,
};

/**
 * Air of waste handling, in id order: a working recycling centre or waste-to-energy plant emits its catalog SC4
 * `air` (recycling 4 / 3, the plant 250 / 20). Landfill tiles emit nothing (X39: SC4's catalog gives a landfill
 * 0 / 0; P3-09).
 */
export function wastePollutionSources(state: GameState): WastePollutionSource[] {
  const out: WastePollutionSource[] = [];
  for (const p of wastePlants(state)) {
    const air = catalogSpec(p.b.kind)?.air;
    if (!p.working || !air) continue;
    out.push({ x: p.b.x, y: p.b.y, w: p.b.w, h: p.b.h, strength: air.strength, radius: air.radius });
  }
  return out;
}

// ---------------------------------------------------------------- landfill NIMBY (P3-09)

/**
 * Landfills as NIMBY sources (BALANCE §13 P; AP-11): every 4-connected block of landfill tiles is one source whose
 * footprint is its tiles — `nimby.strength` (−100) on them, falling linearly to 0 at `nimby.radius` (32) tiles from
 * the nearest of them (Euclidean between tile centres: the rule of parks and air, edge-field.ts); the blocks add up.
 * A landfill tile counts whatever it holds; dezoning it removes it.
 */
export function landfillBlocks(state: GameState, extra?: ReadonlySet<TileIndex>): TileIndex[][] {
  const { width, height, zone } = state.world;
  const size = width * height;
  const isLandfill = (i: number): boolean => zone[i] === ZoneType.Landfill || (extra?.has(i) ?? false);
  const seen = new Uint8Array(size);
  const blocks: TileIndex[][] = [];
  for (let i = 0; i < size; i++) {
    if (seen[i] || !isLandfill(i)) continue;
    const block: TileIndex[] = [];
    const stack = [i];
    seen[i] = 1;
    while (stack.length > 0) {
      const t = stack.pop()!;
      block.push(t);
      const x = t % width;
      const y = (t - x) / width;
      const next = [x > 0 ? t - 1 : -1, x < width - 1 ? t + 1 : -1, y > 0 ? t - width : -1, y < height - 1 ? t + width : -1];
      for (const n of next) {
        if (n < 0 || seen[n] || !isLandfill(n)) continue;
        seen[n] = 1;
        stack.push(n);
      }
    }
    blocks.push(block.sort((a, b) => a - b));
  }
  return blocks;
}

/** Offsets within the NIMBY radius and their Euclidean distances (tile centres), nearest first. */
const RING: { dx: number; dy: number; d: number }[] = (() => {
  const reach = Math.max(0, Math.ceil(NIMBY.radius) - 1);
  const out: { dx: number; dy: number; d: number }[] = [];
  for (let dy = -reach; dy <= reach; dy++) {
    for (let dx = -reach; dx <= reach; dx++) {
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d < NIMBY.radius) out.push({ dx, dy, d });
    }
  }
  return out;
})();

/**
 * Adds the NIMBY of one landfill block to `acc` (≤ 0 per tile): the distance to the block's nearest tile by stamping
 * its edge tiles (a tile inside a block is never the nearest one to a tile outside it), then `strength · falloff`.
 */
function stampBlock(width: number, height: number, zoneOf: (i: number) => boolean, block: readonly TileIndex[], acc: Float64Array): void {
  const reach = Math.max(0, Math.ceil(NIMBY.radius) - 1);
  let x0 = width;
  let y0 = height;
  let x1 = -1;
  let y1 = -1;
  for (const t of block) {
    const x = t % width;
    const y = (t - x) / width;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  }
  const bx0 = Math.max(0, x0 - reach);
  const by0 = Math.max(0, y0 - reach);
  const bx1 = Math.min(width - 1, x1 + reach);
  const by1 = Math.min(height - 1, y1 + reach);
  const bw = bx1 - bx0 + 1;
  const dist = new Float64Array(bw * (by1 - by0 + 1)).fill(Number.POSITIVE_INFINITY);
  for (const t of block) {
    const x = t % width;
    const y = (t - x) / width;
    const edge = x === 0 || y === 0 || x === width - 1 || y === height - 1 || !zoneOf(t - 1) || !zoneOf(t + 1) || !zoneOf(t - width) || !zoneOf(t + width);
    dist[(y - by0) * bw + x - bx0] = 0;
    if (!edge) continue;
    for (const r of RING) {
      const tx = x + r.dx;
      const ty = y + r.dy;
      if (tx < bx0 || ty < by0 || tx > bx1 || ty > by1) continue;
      const k = (ty - by0) * bw + tx - bx0;
      if (r.d < dist[k]!) dist[k] = r.d;
    }
  }
  for (let y = by0; y <= by1; y++) {
    for (let x = bx0; x <= bx1; x++) {
      const d = dist[(y - by0) * bw + x - bx0]!;
      if (d === Number.POSITIVE_INFINITY) continue;
      const share = edgeFalloff(d, NIMBY.radius);
      if (share > 0) acc[y * width + x] = (acc[y * width + x] ?? 0) + NIMBY.strength * share;
    }
  }
}

/**
 * The raw NIMBY of the landfills on every tile (≤ 0, before the cap it shares with the parks, `landfillTerm`):
 * the sum over the blocks of `landfillBlocks`. `extra`: tiles to count as landfill too (a zoning preview). `null`
 * without a landfill.
 */
export function landfillNimbySums(state: GameState, extra?: ReadonlySet<TileIndex>): Float64Array | null {
  const blocks = landfillBlocks(state, extra);
  if (blocks.length === 0) return null;
  const { width, height, zone } = state.world;
  const zoneOf = (i: number): boolean => zone[i] === ZoneType.Landfill || (extra?.has(i) ?? false);
  const acc = new Float64Array(width * height);
  for (const block of blocks) stampBlock(width, height, zoneOf, block, acc);
  return acc;
}

/** What a landfill NIMBY field was made of: the landfill tiles (and the map size). */
interface NimbyCache {
  key: string;
  field: Float64Array | null;
}

const cache = new WeakMap<GameState, NimbyCache>();

/**
 * `landfillNimbySums` of the city now, kept per state: rebuilt only when the landfill tiles or the map size changed
 * (the array must not be written).
 */
export function landfillNimby(state: GameState): Float64Array | null {
  const { width, height, zone } = state.world;
  let key = `${width}x${height}`;
  for (let i = 0; i < zone.length; i++) if (zone[i] === ZoneType.Landfill) key += `,${i}`;
  const known = cache.get(state);
  if (known && known.key === key) return known.field;
  const field = landfillNimbySums(state);
  cache.set(state, { key, field });
  return field;
}

/** Buildings whose street backlog is above the free threshold, in id order: the "street waste" problem. */
export function buildingsOverWasteThreshold(state: GameState): Building[] {
  return state.buildings.filter((b) => b.waste > W.street.freePerBuilding);
}
