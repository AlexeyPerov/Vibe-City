// density (5): the density brush (P2-09, GAME_DESIGN proto-2 §1). A drag rectangle → `setZoneDensity`
// at the density chosen in the HUD (one choice with the zone tools). Zoned R/C/I lots change with or
// without a building; a building keeps its stage, residents and everything it holds — one above the new
// limit only stops growing. Roads and landfill are skipped by the core (red), unzoned land silently,
// lots already at this density for free.
//
// A building larger than one tile changes only as a whole: the core refuses the tiles of a footprint a
// drag covers in part (`partial_footprint`, red) and never widens the area; the preview outlines those
// whole footprints so the player sees what to include. A click (or a hover) on one tile of such a
// building aims at its whole footprint, the way the bulldozer does — the preview shows all of it.

import { BALANCE } from '../../core/config/balance.ts';
import type { ValidationResult } from '../../core/rules/commands.ts';
import { densityAllows } from '../../core/sim/growth-rules.ts';
import type { GameState } from '../../core/state.ts';
import { DensityCode, isZoneKey, type TileRect, type ZoneDensity } from '../../core/types.ts';
import { getBuildingAt, stageKeyOf } from '../../core/world/buildings.ts';
import { rectFromCorners, sameTile } from './geometry.ts';
import { DEFAULT_TOOL_OPTIONS, type DensityChange, type Tool } from './types.ts';

/** Footprint of the R/C/I building larger than one tile on `t`, `null` when there is none. */
function bigZoneBuildingAt(state: GameState, x: number, y: number): TileRect | null {
  const b = getBuildingAt(state, x, y);
  return b && isZoneKey(b.kind) && b.w * b.h > 1 ? { x: b.x, y: b.y, w: b.w, h: b.h } : null;
}

/**
 * What a validated `setZoneDensity` to `density` does: tiles lowered and raised, buildings on the
 * changed tiles already above the new limit (`densityAllows`, the growth rule: they stay and stop
 * growing), and the footprints the gesture covers only in part.
 */
export function densityChange(state: GameState, density: ZoneDensity, result: ValidationResult): DensityChange {
  const { world } = state;
  const code = DensityCode[density];
  let lowered = 0;
  let raised = 0;
  let aboveLimit = 0;
  const seen = new Set<number>();
  for (const i of result.affected) {
    const was = world.density[i] ?? 0;
    if (was > code) lowered += 1;
    else if (was < code) raised += 1;
    const id = world.building[i] ?? 0;
    if (id === 0 || seen.has(id)) continue;
    seen.add(id);
    const b = state.buildingIndex.get(id);
    if (b && isZoneKey(b.kind) && b.state !== 'abandoned' && !densityAllows(density, stageKeyOf(b))) aboveLimit += 1;
  }
  const partial: TileRect[] = [];
  const outlined = new Set<number>();
  for (const issue of result.issues) {
    if (issue.code !== 'partial_footprint') continue;
    for (const i of issue.tiles ?? []) {
      const id = world.building[i] ?? 0;
      const b = id === 0 ? undefined : state.buildingIndex.get(id);
      if (!b || outlined.has(id)) continue;
      outlined.add(id);
      partial.push({ x: b.x, y: b.y, w: b.w, h: b.h });
    }
  }
  return { density, maxStage: BALANCE.density.maxStage[density], lowered, raised, aboveLimit, partial };
}

export const densityTool: Tool = {
  id: 'density',
  build: true,
  frame: 'area',
  target(state, g, options = DEFAULT_TOOL_OPTIONS) {
    const big = sameTile(g.start, g.end) ? bigZoneBuildingAt(state, g.end.x, g.end.y) : null;
    const rect = big ?? rectFromCorners(g.start, g.end);
    return { cmd: { type: 'setZoneDensity', rect, density: options.zoneDensity }, area: rect, outline: big };
  },
  inform(state, target, result) {
    const { cmd } = target;
    return cmd.type === 'setZoneDensity' ? { type: 'density', change: densityChange(state, cmd.density, result) } : null;
  },
};
