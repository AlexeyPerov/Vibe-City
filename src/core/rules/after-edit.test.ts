// A command's power and water recompute keeps the networks' geometry its edit did not touch (P4-09, `keptGeometry`):
// the result must be exactly a full recompute's — the layers, the grid and network figures.

import { describe, expect, it } from 'vitest';
import { createNewGame } from '../state.ts';
import { recomputeUtilities } from '../sim/utilities.ts';
import { GameSession } from '../../game/session.ts';
import { deserialize, serialize } from '../../persistence/format.ts';
import type { Command } from './commands.ts';
import { keptGeometry } from './after-edit.ts';

const road = (x0: number, y0: number, x1: number, y1: number): { x: number; y: number }[] => {
  const path: { x: number; y: number }[] = [];
  const n = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
  for (let k = 0; k <= n; k++) path.push({ x: x0 + Math.sign(x1 - x0) * k, y: y0 + Math.sign(y1 - y0) * k });
  return path;
};

/** e2e-town-32's recipe (fixtures/saves/README.md), grown 400 days. */
function town(): GameSession {
  const s = new GameSession(createNewGame({ seed: 2026, size: 32, createdAt: '' }), { speed: 0 });
  const cmds: Command[] = [
    { type: 'buildRoad', path: road(4, 4, 19, 4) },
    { type: 'buildRoad', path: road(4, 10, 19, 10) },
    { type: 'buildRoad', path: road(4, 16, 19, 16) },
    { type: 'buildRoad', path: road(4, 4, 4, 16) },
    { type: 'buildRoad', path: road(12, 4, 12, 16) },
    { type: 'zone', rect: { x: 5, y: 5, w: 7, h: 5 }, zone: 'R', density: 'high' },
    { type: 'zone', rect: { x: 5, y: 11, w: 7, h: 5 }, zone: 'R', density: 'high' },
    { type: 'zone', rect: { x: 13, y: 5, w: 7, h: 5 }, zone: 'C', density: 'high' },
    { type: 'zone', rect: { x: 13, y: 11, w: 7, h: 5 }, zone: 'I', density: 'high' },
    { type: 'placeBuilding', kind: 'coal_plant', x: 21, y: 24 },
    { type: 'buildPowerLine', path: road(21, 23, 21, 19) },
    { type: 'placeBuilding', kind: 'water_pump', x: 2, y: 11 },
    { type: 'buildPipe', path: road(2, 10, 12, 10) },
    { type: 'buildPipe', path: road(12, 4, 12, 16) },
  ];
  for (const cmd of cmds) expect(s.dispatch(cmd).ok, cmd.type).toBe(true);
  s.step(400);
  return s;
}

/** What a recompute decides: the layers and the figures of every grid and network. */
function outcome(state: ReturnType<typeof createNewGame>) {
  return {
    power: [...state.world.power],
    water: [...state.world.water],
    grids: state.stats.powerGrids.map((g) => ({ ...g })),
    networks: state.stats.waterGrids.map((g) => ({ ...g })),
  };
}

describe('keptGeometry', () => {
  it('names what each edit leaves: pipes keep the grids, lines and zones the networks, buildings neither', () => {
    expect(keptGeometry({ tiles: [1], roads: false, buildings: false, pipes: true })).toEqual({ grids: true, networks: false });
    expect(keptGeometry({ tiles: [1], roads: false, buildings: false, conductors: true })).toEqual({ grids: false, networks: true });
    expect(keptGeometry({ tiles: [1], roads: true, buildings: false })).toEqual({ grids: true, networks: true });
    expect(keptGeometry({ tiles: [1], roads: false, buildings: true })).toEqual({ grids: false, networks: false });
    expect(keptGeometry({ tiles: [1], roads: false, buildings: false })).toBeNull();
  });

  it.each<[string, Command]>([
    ['a pipe', { type: 'buildPipe', path: road(2, 18, 12, 18) }],
    ['pipes taken out', { type: 'removePipes', rect: { x: 6, y: 10, w: 3, h: 1 } }],
    ['a power line', { type: 'buildPowerLine', path: road(25, 8, 25, 14) }],
    ['a zone strip', { type: 'zone', rect: { x: 22, y: 2, w: 4, h: 1 }, zone: 'I', density: 'low' }],
    ['a power line tile bulldozed', { type: 'bulldoze', rect: { x: 21, y: 21, w: 1, h: 1 } }],
    ['a road', { type: 'buildRoad', path: road(4, 17, 12, 17) }],
    ['a pump', { type: 'placeBuilding', kind: 'water_pump', x: 2, y: 9 }],
  ])('after %s the kept geometry gives a full recompute’s result', (_name, cmd) => {
    const s = town();
    expect(s.dispatch(cmd).ok).toBe(true);
    const kept = outcome(s.state);
    const copy = deserialize(JSON.parse(JSON.stringify(serialize(s.state, ''))));
    recomputeUtilities(copy);
    expect(kept).toEqual(outcome(copy));
  });
});
