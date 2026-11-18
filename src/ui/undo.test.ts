import { describe, expect, it } from 'vitest';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../core/rules/test-helpers.ts';
import { GameSession } from '../game/session.ts';
import { undoView, type UndoView } from '../game/undo-view.ts';
import { en } from './i18n/en.ts';
import { isMacPlatform, undoButtonModel, undoFlash } from './undo.ts';

const ROW = HIGHWAY_ROW + 1;

function paused() {
  return new GameSession(blankGame({ funds: 50_000 }), { speed: 0 });
}

describe('Undo button texts (P2-D52)', () => {
  it('a plant: the refund on the button; what, where, refund, deadline and key in the tooltip', () => {
    const s = paused();
    s.step(10);
    s.dispatch({ type: 'buildRoad', path: [{ x: 3, y: ROW }] });
    s.dispatch({ type: 'placeBuilding', kind: 'coal_plant', x: 10, y: ROW });
    const model = undoButtonModel(undoView(s)!, s.state.tick, false);
    expect(model).toMatchObject({ short: 'coal power plant', amount: '+$10,000', blocked: false });
    expect(model.tip).toBe(
      'Undo the coal power plant at 10, 5. Refunds $10,000, all it cost. Possible until the month closes (Feb 1, 2000, in 20 days of game time). ' +
        'Then 1 earlier action, latest first. (Ctrl+Z)',
    );
    expect(undoButtonModel(undoView(s)!, s.state.tick, true).tip).toMatch(/\(⌘Z\)$/);
  });

  it("refused: \"can't\" and the reason for this kind of action", () => {
    const s = paused();
    s.dispatch({ type: 'buildRoad', path: [3, 4, 5].map((x) => ({ x, y: ROW })) });
    stampBuilding(s.state, { x: 4, y: ROW + 2 });
    const model = undoButtonModel(undoView(s)!, s.state.tick, false);
    expect(model).toMatchObject({ short: en.undo.cannot, amount: '', blocked: true });
    expect(model.tip).toBe(
      "Can't undo the road (3 tiles) at 3, 5: a building has appeared within 3 tiles of it since. Undo goes back one action at a time, latest first.",
    );
  });

  it('a placement that replaced houses (P2-D53): "can\'t", the tooltip and the note say why', () => {
    const s = paused();
    s.dispatch({ type: 'zone', rect: { x: 10, y: ROW, w: 2, h: 2 }, zone: 'R' });
    stampBuilding(s.state, { x: 10, y: ROW });
    expect(s.dispatch({ type: 'placeBuilding', kind: 'fire_station', x: 10, y: ROW, replace: true }).ok).toBe(true);
    const view = undoView(s)!;
    expect(view).toMatchObject({ blocked: 'undo_demolished', more: 0, action: { type: 'building', building: 'fire_station' } });
    const model = undoButtonModel(view, s.state.tick, false);
    expect(model).toMatchObject({ short: en.undo.cannot, amount: '', blocked: true });
    expect(model.tip).toBe(
      "Can't undo the fire station at 10, 5: buildings were demolished to make room for it, and they cannot be brought back. " +
        'Undo goes back one action at a time, latest first.',
    );
    expect(undoFlash(32, s.undo())).toEqual({ text: "Can't undo", detail: 'buildings were demolished', ok: false });
  });

  it('a queued command: no amount, its short name instead; the tooltip says nothing was paid', () => {
    const view: UndoView = {
      action: { type: 'zone', tiles: 4, zone: 'I', density: 'medium', building: null, at: { x: 1, y: 2 } },
      queued: true,
      refund: 0,
      blocked: null,
      until: null,
      more: 0,
    };
    const model = undoButtonModel(view, 0, false);
    expect(model).toMatchObject({ short: 'I zone', amount: '', blocked: false });
    expect(model.tip).toBe('Undo the industrial zoning (4 tiles, medium) at 1, 2. It is not built yet: nothing was paid. (Ctrl+Z)');
  });

  it('the note after a press: done with the refund, refused with the reason, nothing to undo', () => {
    const s = paused();
    expect(undoFlash(32, s.undo())).toEqual({ text: 'Nothing to undo', detail: '', ok: false });
    s.dispatch({ type: 'zone', rect: { x: 5, y: ROW, w: 2, h: 1 }, zone: 'R' });
    s.dispatch({ type: 'placeBuilding', kind: 'water_pump', x: 10, y: ROW });
    expect(undoFlash(32, s.undo())).toEqual({ text: 'Undone: water pump', detail: '+$1,400', ok: true });
    stampBuilding(s.state, { x: 5, y: ROW });
    expect(undoFlash(32, s.undo())).toEqual({ text: "Can't undo", detail: 'built on since', ok: false });

    const running = new GameSession(blankGame({ funds: 50_000 }), { speed: 1 });
    running.dispatch({ type: 'buildRoad', path: [{ x: 3, y: ROW }, { x: 3, y: ROW + 1 }] });
    expect(undoFlash(32, running.undo())).toEqual({ text: 'Undone: road', detail: 'before it was built', ok: true });
  });

  it('names the shortcut ⌘Z on Apple platforms', () => {
    expect(isMacPlatform({ platform: 'MacIntel' })).toBe(true);
    expect(isMacPlatform({ platform: '', userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0)' })).toBe(true);
    expect(isMacPlatform({ platform: 'Win32' })).toBe(false);
    expect(isMacPlatform(undefined)).toBe(false);
  });
});
