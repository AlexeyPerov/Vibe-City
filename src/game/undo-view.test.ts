import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { placeableSpec } from '../core/config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../core/rules/test-helpers.ts';
import { GameSession } from './session.ts';
import { undoActionOf, undoView } from './undo-view.ts';

const ROW = HIGHWAY_ROW + 1;

describe('undoView: what the Undo button shows (P2-D52)', () => {
  it('nothing to undo → null; a placed building: its kind, place, refund and deadline', () => {
    const s = new GameSession(blankGame({ funds: 50_000 }), { speed: 0 });
    expect(undoView(s)).toBeNull();
    s.step(12);
    s.dispatch({ type: 'placeBuilding', kind: 'primary_school', x: 4, y: ROW });
    const { w, h, cost } = placeableSpec('primary_school');
    expect(undoView(s)).toEqual({
      action: { type: 'building', tiles: w * h, zone: null, density: null, building: 'primary_school', at: { x: 4, y: ROW } },
      queued: false,
      refund: cost,
      blocked: null,
      until: 30,
      more: 0,
    });
  });

  it('a zoning: zone, density and tiles; blocked with the reason once a building appears; deeper steps hidden then', () => {
    const s = new GameSession(blankGame({ funds: 50_000 }), { speed: 0 });
    s.dispatch({ type: 'buildRoad', path: [{ x: 3, y: ROW }] });
    s.dispatch({ type: 'zone', rect: { x: 5, y: ROW, w: 2, h: 3 }, zone: 'C' });
    const view = undoView(s)!;
    expect(view.action).toMatchObject({ type: 'zone', zone: 'C', density: BALANCE.density.zoneDefault, tiles: 6, at: { x: 5, y: ROW } });
    expect(view).toMatchObject({ refund: 6 * BALANCE.density.zoneCost.low, blocked: null, more: 1 });
    stampBuilding(s.state, { kind: 'C', x: 6, y: ROW + 1 });
    expect(undoView(s)).toMatchObject({ blocked: 'undo_built', more: 0 });
  });

  it('running: a command still in the queue is shown as queued, nothing to refund', () => {
    const s = new GameSession(blankGame({ funds: 50_000 }), { speed: 1 });
    s.dispatch({ type: 'setZoneDensity', rect: { x: 0, y: 0, w: 1, h: 1 }, density: 'high' }); // refused: nothing zoned
    s.dispatch({ type: 'zoneLandfill', rect: { x: 5, y: ROW, w: 2, h: 2 } });
    expect(undoView(s)).toMatchObject({ action: { type: 'landfill', tiles: 4 }, queued: true, refund: 0, until: null });
  });

  it('names density changes and roads by their command', () => {
    expect(undoActionOf(32, { type: 'setZoneDensity', rect: { x: 1, y: 2, w: 1, h: 1 }, density: 'medium' }, [66])).toEqual({
      type: 'density',
      tiles: 1,
      zone: null,
      density: 'medium',
      building: null,
      at: { x: 2, y: 2 },
    });
    expect(undoActionOf(32, { type: 'buildRoad', path: [{ x: 3, y: 1 }] }, [35]).at).toEqual({ x: 3, y: 1 });
  });
});
