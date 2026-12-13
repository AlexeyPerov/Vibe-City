import { describe, expect, it } from 'vitest';
import { capacityOf } from '../../core/sim/stages.ts';
import { BALANCE } from '../../core/config/balance.ts';
import { placeableSpec } from '../../core/config/civic.ts';
import { demolitionCost } from '../../core/rules/cmd-bulldoze.ts';
import { blankGame, HIGHWAY_ROW, run, stampBuilding, shoreFor } from '../../core/rules/test-helpers.ts';
import { validateCommand } from '../../core/rules/validate.ts';
import { placementEffect } from '../../core/sim/placement-effects.ts';
import { placementOutlook, reachRect } from '../../core/sim/placement.ts';
import { ZoneType } from '../../core/types.ts';
import { PLACED_KIND } from './place.ts';
import { describePreview, previewTiles } from './preview-model.ts';
import { TOOLS } from './registry.ts';
import type { ToolGesture, ToolId } from './types.ts';
import { applyDepartmentFunding } from '../../core/rules/cmd-finance.ts';

const at = (x: number, y: number, shift = false): ToolGesture => ({ start: { x, y }, end: { x, y }, shift, dragging: false });
const NEAR = HIGHWAY_ROW + 1;

function previewOf(state: ReturnType<typeof blankGame>, id: ToolId, x: number, y: number, shift = false) {
  const tool = TOOLS[id];
  const target = tool.target(state, at(x, y, shift));
  const withCmd = { ...target, cmd: target.cmd! };
  const result = validateCommand(state, withCmd.cmd);
  return describePreview(state.world, id, 'hover', withCmd, result, tool.inform?.(state, withCmd, result) ?? null);
}

/** Every placement tool (P3-13: one per catalog kind). */
const PLACE_TOOL_KINDS = Object.entries(PLACED_KIND) as [ToolId, NonNullable<(typeof PLACED_KIND)[ToolId]>][];

describe('civic placement tools (P2-09)', () => {
  it('every catalog kind (P3-13): the catalog footprint at the cursor, the reach frame, and the release charges the previewed price', () => {
    expect(PLACE_TOOL_KINDS).toHaveLength(27); // with the water treatment plant (P4-00) and the beach (P5-01)
    for (const [id, kind] of PLACE_TOOL_KINDS) {
      const state = blankGame({ funds: 100_000 });
      shoreFor(state, kind, 10, NEAR);
      const spec = placeableSpec(kind);
      const p = previewOf(state, id, 10, NEAR);
      expect(p.cmd).toEqual({ type: 'placeBuilding', kind, x: 10, y: NEAR });
      expect(p.outline).toEqual({ x: 10, y: NEAR, w: spec.w, h: spec.h });
      expect(p.okTiles).toHaveLength(spec.w * spec.h);
      expect(p.result.cost).toBe(spec.cost);
      expect(p.reach).toEqual(reachRect(kind, 10, NEAR, 32, 32));
      expect(previewTiles(state.world, p).area).toEqual(p.reach);
      expect(p.info).toEqual({ type: 'placement', outlook: placementOutlook(state, kind, 10, NEAR), effect: placementEffect(state, kind, 10, NEAR) });
      const { result, spent } = run(state, p.cmd);
      expect(result.ok, id).toBe(true);
      expect(spent, id).toBe(p.result.cost);
      expect(state.buildings.at(-1)).toMatchObject({ kind, x: 10, y: NEAR, state: spec.buildDays > 0 ? 'construction' : 'active' });
    }
  });

  it('warns before buying what will not work, without blocking: no road, power or water, no funding', () => {
    const state = blankGame({ funds: 100_000 });
    // Recycling needs a road and power (P3-09), the waste-to-energy plant only a road.
    expect(previewOf(state, 'place-recycling_center', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: ['no_power'] });
    expect(previewOf(state, 'place-recycling_center', 10, 20)).toMatchObject({ severity: 'ok', warnings: ['no_road', 'no_power'] });
    expect(previewOf(state, 'place-waste_to_energy', 10, 20)).toMatchObject({ severity: 'ok', warnings: ['no_road'] });
    // Schools and health work without a road, power and water (P3-07): nothing to warn about.
    expect(previewOf(state, 'place-clinic', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: [] });
    expect(previewOf(state, 'place-primary_school', 10, 20)).toMatchObject({ severity: 'ok', warnings: [] });
    applyDepartmentFunding(state, 'education', 0);
    expect(previewOf(state, 'place-primary_school', 10, 20)).toMatchObject({ severity: 'ok', warnings: ['unfunded'] });
    expect(previewOf(state, 'place-park', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: [] });
    applyDepartmentFunding(state, 'parks', 0);
    expect(previewOf(state, 'place-plaza', 10, NEAR)).toMatchObject({ severity: 'ok', warnings: ['unfunded'] });
  });

  it('zoned land and an empty landfill are cleared by the placement; a road refuses it with the core reason', () => {
    const state = blankGame({ funds: 100_000 });
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 1, h: 1 }, zone: 'R' });
    const zoned = previewOf(state, 'place-police_station', 10, NEAR);
    // Police works without power and water (P3-05): nothing to warn about.
    expect(zoned).toMatchObject({ severity: 'ok', issue: null, warnings: [], demolishTiles: [] });
    const police = placeableSpec('police_station');
    expect(zoned.okTiles).toHaveLength(police.w * police.h);
    expect(zoned.info?.type === 'placement' && zoned.info.outlook.clearance).toMatchObject({ lots: 1, landfill: 0, buildings: [] });
    expect(previewOf(state, 'place-police_station', 10, HIGHWAY_ROW)).toMatchObject({ severity: 'blocked', issue: 'occupied', warnings: [] });
    run(state, { type: 'zoneLandfill', rect: { x: 20, y: NEAR, w: 2, h: 2 } });
    expect(state.world.zone[NEAR * 32 + 20]).toBe(ZoneType.Landfill);
    const park = previewOf(state, 'place-park', 20, NEAR);
    expect(park).toMatchObject({ severity: 'ok', issue: null });
    expect(park.info?.type === 'placement' && park.info.outlook.clearance).toMatchObject({ lots: 0, landfill: 1 });
    // Off the map: out of bounds, no outlook.
    expect(previewOf(state, 'place-primary_school', 31, NEAR)).toMatchObject({ issue: 'out_of_bounds', info: null, warnings: [] });
  });

  it('houses in the way: red with the reason; with Shift the replace command, demolition tiles and the total price', () => {
    // A 2×2 footprint (the primary school) half over a merged 2×2 house.
    const state = blankGame({ funds: 100_000 });
    const { world } = state;
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 4, h: 2 }, zone: 'R', density: 'high' });
    stampBuilding(state, { x: 10, y: NEAR });
    const big = stampBuilding(state, { x: 12, y: NEAR, w: 2, h: 2, stage: 3 });
    const footprint = [NEAR * 32 + 11, NEAR * 32 + 12, (NEAR + 1) * 32 + 11, (NEAR + 1) * 32 + 12];
    const demolished = [NEAR * 32 + 12, NEAR * 32 + 13, (NEAR + 1) * 32 + 12, (NEAR + 1) * 32 + 13];
    const spec = placeableSpec('primary_school');
    expect([spec.w, spec.h]).toEqual([2, 2]);

    const plain = previewOf(state, 'place-primary_school', 11, NEAR);
    expect(plain.cmd).toEqual({ type: 'placeBuilding', kind: 'primary_school', x: 11, y: NEAR });
    expect(plain).toMatchObject({ severity: 'blocked', issue: 'buildings_in_way', okTiles: [], demolishTiles: [] });
    expect(plain.badTiles).toEqual([NEAR * 32 + 12, (NEAR + 1) * 32 + 12]);
    const clearance = plain.info?.type === 'placement' ? plain.info.outlook.clearance : null;
    expect(clearance).toMatchObject({ buildings: [big.id], demolition: demolitionCost(big), lots: 2 });

    const replace = previewOf(state, 'place-primary_school', 11, NEAR, true);
    expect(replace.cmd).toEqual({ type: 'placeBuilding', kind: 'primary_school', x: 11, y: NEAR, replace: true });
    expect(replace).toMatchObject({ severity: 'ok', issue: null, badTiles: [] });
    expect(replace.result.cost).toBe(spec.cost + demolitionCost(big));
    expect(replace.result.affected).toEqual([...footprint, NEAR * 32 + 13, (NEAR + 1) * 32 + 13]);
    expect(replace.demolishTiles).toEqual(demolished);
    expect(replace.okTiles).toEqual([NEAR * 32 + 11, (NEAR + 1) * 32 + 11]);
    expect(previewTiles(world, replace).demolish).toEqual(demolished);
    const { result, spent } = run(state, replace.cmd);
    expect(result.ok).toBe(true);
    expect(spent).toBe(replace.result.cost);
    expect(state.buildingIndex.has(big.id)).toBe(false);
  });

  it('with Shift but short of the total: blocked and named, every tile it would change red, nothing magenta', () => {
    const state = blankGame({ funds: 100_000 });
    run(state, { type: 'zone', rect: { x: 10, y: NEAR, w: 1, h: 1 }, zone: 'R' });
    stampBuilding(state, { x: 10, y: NEAR, stage: 3 });
    state.economy.funds = placeableSpec('park').cost; // the park alone, not its demolition
    const p = previewOf(state, 'place-park', 10, NEAR, true);
    expect(p).toMatchObject({ severity: 'blocked', issue: 'insufficient_funds', okTiles: [], demolishTiles: [] });
    expect(p.result.cost).toBe(placeableSpec('park').cost + 30);
    expect(p.badTiles).toEqual([NEAR * 32 + 10]);
  });

  it('not enough money: blocked and named, but the warnings still show what it would lack', () => {
    const plant = placeableSpec('recycling_center');
    const state = blankGame({ funds: plant.cost - 1 });
    const p = previewOf(state, 'place-recycling_center', 10, NEAR);
    expect(p).toMatchObject({ severity: 'blocked', issue: 'insufficient_funds', warnings: ['no_power'] });
    expect(p.okTiles).toEqual([]);
    expect(p.badTiles).toHaveLength(plant.w * plant.h);
    expect(run(state, p.cmd).spent).toBe(0);
    expect(state.buildings).toHaveLength(0);
  });
});

describe('what a placement would do around it (UX review, Medium 2, P2-D55)', () => {
  /** A row of stage-1 houses on R lots right below the highway, x from x0 to x1 (every other tile). */
  function homes(state: ReturnType<typeof blankGame>, x0: number, x1: number): void {
    run(state, { type: 'zone', rect: { x: x0, y: NEAR, w: x1 - x0 + 1, h: 2 }, zone: 'R' });
    for (let x = x0; x <= x1; x += 2) stampBuilding(state, { x, y: NEAR });
  }

  it('a power plant next to homes: the pollution effect and its footprint by band; far away: smoke, but no homes', () => {
    const state = blankGame({ funds: 100_000 });
    homes(state, 2, 9);
    const near = previewOf(state, 'place-coal_plant', 11, NEAR);
    expect(near.info?.type === 'placement' && near.info.effect).toEqual(placementEffect(state, 'coal_plant', 11, NEAR));
    const effect = near.info?.type === 'placement' ? near.info.effect : null;
    expect(effect?.type).toBe('pollution');
    if (effect?.type !== 'pollution') return;
    expect(effect.harm.homes).toBeGreaterThan(0);
    expect(effect.harm.lots).toBeGreaterThan(0);
    const bands = previewTiles(state.world, near).harm!;
    expect([...bands[0], ...bands[1], ...bands[2]].sort((a, b) => a - b)).toEqual(effect.harm.tiles);
    expect(bands[2].length).toBeGreaterThan(0); // right next to it: the strongest tint
    expect(bands[0].length).toBeGreaterThan(0); // at the rim: the lightest
    const far = previewOf(state, 'place-coal_plant', 26, NEAR + 4);
    const farEffect = far.info?.type === 'placement' ? far.info.effect : null;
    expect(farEffect).toMatchObject({ type: 'pollution', harm: { homes: 0, shops: 0, lots: 0 } });
    expect(farEffect?.type === 'pollution' && farEffect.harm.tiles.length).toBeGreaterThan(0);
    // Refused (on the highway): no effect, no footprint.
    const refused = previewOf(state, 'place-coal_plant', 11, HIGHWAY_ROW);
    expect(refused.info?.type === 'placement' && refused.info.effect).toBeNull();
    expect(previewTiles(state.world, refused).harm).toEqual([[], [], []]);
    // A pump (SC4 air 1 / 1) pollutes only its own tile: no footprint around it.
    const pump = previewOf(state, 'place-water_pump', 11, NEAR);
    expect(pump.info).toMatchObject({ effect: { type: 'pollution', harm: { tiles: [] } } });
    expect(previewTiles(state.world, pump).harm).toEqual([[], [], []]);
  });

  it('a police station among homes with none: it would cut the crime of all it reaches; a park lifts the lots around it', () => {
    const state = blankGame({ funds: 100_000 });
    homes(state, 2, 13);
    const p = previewOf(state, 'place-police_station', 14, NEAR); // 3×2 on x 14..16, radius 24 from its centre (15.5, NEAR + 1)
    const effect = p.info?.type === 'placement' ? p.info.effect : null;
    expect(effect?.type).toBe('police');
    if (effect?.type !== 'police') return;
    const residents = 6 * capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 });
    expect(effect.gain).toMatchObject({ strength: 200, radius: 24, inReach: 6, homes: 6, residents });
    expect(previewTiles(state.world, p).harm).toEqual([[], [], []]);
    const park = previewOf(state, 'place-park', 8, NEAR + 2);
    expect(park.info).toMatchObject({ effect: { type: 'park', lift: { radius: placeableSpec('park').radius } } });
    expect(placeableSpec('park').radius).toBe(15);
    const lift = park.info?.type === 'placement' && park.info.effect?.type === 'park' ? park.info.effect.lift : null;
    expect(lift!.lifted).toBeGreaterThan(0);
  });

  it('with Shift over houses: the homes it replaces leave the count', () => {
    const state = blankGame({ funds: 100_000 });
    homes(state, 2, 13);
    const p = previewOf(state, 'place-police_station', 2, NEAR, true);
    expect(p.severity).toBe('ok');
    const effect = p.info?.type === 'placement' ? p.info.effect : null;
    // Of six houses, the two under the 3×2 station (x 2 and 4) go: four are left to protect.
    expect(effect).toMatchObject({ type: 'police', gain: { homes: 4, residents: 4 * capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 }) } });
  });
});
