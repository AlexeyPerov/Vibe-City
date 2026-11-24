import { describe, expect, it } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { createWorldChange, type WorldChange } from '../../core/events.ts';
import { blankGame, run, stampBuilding } from '../../core/rules/test-helpers.ts';
import type { GameState } from '../../core/state.ts';
import { RoadType } from '../../core/types.ts';
import { chunkIdOf, chunkRect, markTileDirty } from '../../core/world/chunks.ts';
import { idx } from '../../core/world/world.ts';
import { FENCE } from '../../procgen/waste/index.ts';
import {
  BACKLOG_LEVELS,
  backlogLevel,
  landfillSides,
  landfillStoredAt,
  PILE_LEVELS,
  pileLevel,
  WasteLayer,
  wasteItems,
} from './waste.ts';

const FREE = BALANCE.waste.street.freePerBuilding;
const CAP = BALANCE.sanitation.landfill.capacityPerTile;

/** 32×32, highway on row 4; a 2×2 landfill at (10, 10) with a road along its north side. */
function landfillGame(): GameState {
  const state = blankGame({ funds: 1_000_000 });
  for (let x = 9; x <= 13; x++) state.world.road[idx(state.world, x, 9)] = RoadType.Road;
  expect(run(state, { type: 'zoneLandfill', rect: { x: 10, y: 10, w: 2, h: 2 } }).result.ok).toBe(true);
  return state;
}

function wasteChange(state: GameState, tiles: readonly number[]): WorldChange {
  const change = createWorldChange();
  for (const i of tiles) markTileDirty(change.dirty, state.world, 'waste', i);
  return change;
}

function setStored(state: GameState, tile: number, stored: number): void {
  const cells = state.waste.landfill.filter((c) => c.tile !== tile);
  if (stored > 0) cells.push({ tile, stored, remainder: 0 });
  state.waste.landfill = cells.sort((a, b) => a.tile - b.tile);
}

describe('waste levels', () => {
  it('backlog shows above the harmless threshold, piles from the first unit', () => {
    expect(backlogLevel(0)).toBe(0);
    expect(backlogLevel(FREE)).toBe(0);
    expect(backlogLevel(FREE + 1)).toBe(1);
    expect(backlogLevel(FREE + BACKLOG_LEVELS[0])).toBe(2);
    expect(backlogLevel(FREE + BACKLOG_LEVELS[1])).toBe(3);
    expect(backlogLevel(1_000_000)).toBe(3);
    expect(pileLevel(0)).toBe(0);
    expect(pileLevel(1)).toBe(1);
    expect(pileLevel(PILE_LEVELS[0])).toBe(2);
    expect(pileLevel(PILE_LEVELS[1])).toBe(3);
  });

  it('finds a landfill tile in the sorted cells', () => {
    const cells = [5, 9, 40, 41].map((tile) => ({ tile, stored: tile * 10, remainder: 0 }));
    expect(landfillStoredAt(cells, 40)).toBe(400);
    expect(landfillStoredAt(cells, 6)).toBe(0);
    expect(landfillStoredAt([], 6)).toBe(0);
  });
});

describe('WasteLayer', () => {
  it('fences a landfill site on its outer sides, with gates towards the road', () => {
    const state = landfillGame();
    expect(landfillSides(state.world, 10, 10)).toEqual({ sides: FENCE.N | FENCE.W, gates: FENCE.N });
    expect(landfillSides(state.world, 11, 11)).toEqual({ sides: FENCE.S | FENCE.E, gates: 0 });
    const items = wasteItems(state, chunkRect(state.world, 0));
    expect(items.map((it) => it.key)).toEqual([`fence:${FENCE.N | FENCE.W}:${FENCE.N}`, `fence:${FENCE.N | FENCE.E}:${FENCE.N}`, `fence:${FENCE.S | FENCE.W}:0`, `fence:${FENCE.S | FENCE.E}:0`]);
  });

  it('shows the fill stage of every landfill tile and rebuilds a chunk only when a stage changes', () => {
    const state = landfillGame();
    const layer = new WasteLayer();
    const tile = idx(state.world, 10, 10);
    const chunk = chunkIdOf(state.world, 10, 10);
    layer.build(state, chunk, chunkRect(state.world, chunk));
    const empty = layer.stats.triangles;

    setStored(state, tile, 10);
    expect([...layer.affectedChunks(wasteChange(state, [tile]), state.world, state)]).toEqual([chunk]);
    layer.build(state, chunk, chunkRect(state.world, chunk));
    const first = layer.stats.triangles;
    expect(first).toBeGreaterThan(empty);

    // More mass within the same stage (under 25%): nothing to rebuild.
    setStored(state, tile, Math.floor(CAP * 0.2));
    expect([...layer.affectedChunks(wasteChange(state, [tile]), state.world, state)]).toEqual([]);
    expect(layer.stats.skipped).toBe(1);

    // Half full, then full: new stages, bigger heaps.
    setStored(state, tile, CAP / 2);
    expect([...layer.affectedChunks(wasteChange(state, [tile]), state.world, state)]).toEqual([chunk]);
    layer.build(state, chunk, chunkRect(state.world, chunk));
    const half = layer.stats.triangles;
    setStored(state, tile, CAP);
    layer.build(state, chunk, chunkRect(state.world, chunk));
    expect(half).toBeGreaterThan(first);
    expect(layer.stats.triangles).toBeGreaterThan(half);
    expect(wasteItems(state, chunkRect(state.world, chunk)).find((it) => it.key.startsWith('heap'))?.key).toMatch(/^heap:4:/);
  });

  it('draws one cluster per building or pile, whatever the mass (no mesh per unit)', () => {
    const state = blankGame({ funds: 1_000_000 });
    stampBuilding(state, { kind: 'R', x: 6, y: 6, waste: FREE });
    const busy = stampBuilding(state, { kind: 'R', x: 8, y: 6, waste: FREE + 3 });
    state.waste.street = [{ tile: idx(state.world, 12, 6), amount: 2 }];
    const layer = new WasteLayer();
    const rect = chunkRect(state.world, 0);
    expect(wasteItems(state, rect).map((it) => it.key.split(':')[0])).toEqual(['pile', 'litter']);
    layer.build(state, 0, rect);
    expect(layer.stats.items).toBe(2);
    busy.waste = FREE + 100;
    state.waste.street[0]!.amount = 100;
    layer.build(state, 0, rect);
    const top = layer.stats.triangles;
    busy.waste = 1_000_000;
    state.waste.street[0]!.amount = 1_000_000;
    layer.build(state, 0, rect);
    expect(layer.stats.items).toBe(2);
    expect(layer.stats.triangles).toBe(top);
    // A pile on a building's lot keeps to a corner instead of the tile's middle.
    stampBuilding(state, { kind: 'C', x: 12, y: 6 });
    expect(wasteItems(state, rect).map((it) => it.key.split(':')[0])).toEqual(['litter', 'litter']);
  });

  it('turns litter with its building towards the road', () => {
    const state = blankGame({ funds: 1_000_000 });
    const b = stampBuilding(state, { kind: 'R', x: 8, y: 8, waste: FREE + 20 });
    state.world.road[idx(state.world, 9, 8)] = RoadType.Road;
    expect(wasteItems(state, chunkRect(state.world, 0))[0]).toMatchObject({ x: b.x, z: b.y, turns: 3 });
  });

  it('keeps every vertex inside the chunk bounds', () => {
    const state = landfillGame();
    for (const tile of [idx(state.world, 10, 10), idx(state.world, 11, 11)]) setStored(state, tile, CAP);
    stampBuilding(state, { kind: 'C', x: 14, y: 14, w: 2, h: 2, level: 3, waste: 500 });
    const layer = new WasteLayer();
    const rect = chunkRect(state.world, 0);
    const data = layer.build(state, 0, rect)!;
    const box = layer.bounds(rect);
    for (let i = 0; i < data.positions.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        expect(data.positions[i + k]!).toBeGreaterThanOrEqual(box.min[k]! - 1e-6);
        expect(data.positions[i + k]!).toBeLessThanOrEqual(box.max[k]! + 1e-6);
      }
    }
    // Clusters share cached meshes: a second identical build generates nothing new.
    const cached = layer.cachedMeshes;
    layer.build(state, 0, rect);
    expect(layer.cachedMeshes).toBe(cached);
  });

  it('a funding change touches no waste chunk', () => {
    const state = landfillGame();
    const layer = new WasteLayer();
    for (let c = 0; c < 4; c++) layer.build(state, c, chunkRect(state.world, c));
    const change = run(state, { type: 'setFunding', department: 'waste', level: 0 }).ctx.changes;
    expect([...layer.affectedChunks(change, state.world, state)]).toEqual([]);
  });
});
