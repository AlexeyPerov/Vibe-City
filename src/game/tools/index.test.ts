import { afterEach, describe, expect, it, vi } from 'vitest';
import { BALANCE } from '../../core/config/balance.ts';
import { placeableSpec } from '../../core/config/civic.ts';
import { blankGame, HIGHWAY_ROW, stampBuilding } from '../../core/rules/test-helpers.ts';
import { capacityOf, maxStageOf } from '../../core/sim/stages.ts';
import { DensityCode, RoadType, ZoneType, type BuildingStage, type TileRect } from '../../core/types.ts';
import { createEmitter, type InputEvents, type TilePointerEvent } from '../input-events.ts';
import { GameSession } from '../session.ts';
import { openMonthNet, openMonthView } from '../ui-management.ts';
import { MEMO_MAX_AGE_MS, NOTICE_MS, ToolController, type ToolUiState, type ToolView } from './index.ts';
import { PLACED_KIND } from './place.ts';
import type { PreviewTiles } from './preview-model.ts';

const W = 32;
const at = (x: number, y: number): number => y * W + x;

function pointer(x: number, y: number, mods: Partial<TilePointerEvent> = {}): TilePointerEvent {
  return { x, y, inside: true, screenX: x * 10, screenY: y * 10, shift: false, ctrl: false, alt: false, ...mods };
}

/** A controller over a paused 32×32 blank map, a scripted input and a recording view. */
function setup(funds?: number) {
  const session = new GameSession(blankGame(funds === undefined ? {} : { funds }), { speed: 0 });
  const emitter = createEmitter();
  const keys = new Map<string, (e: KeyboardEvent) => void>();
  const input = {
    on: emitter.on,
    bindKey(code: string, handler: (e: KeyboardEvent) => void) {
      keys.set(code, handler);
      return () => keys.delete(code);
    },
  };
  const frames = new Set<(dt: number) => void>();
  const view = {
    grid: false,
    zoning: false,
    hoverFrame: null as TileRect | null,
    shown: null as PreviewTiles | null,
    onBeforeFrame(cb: (dt: number) => void) {
      frames.add(cb);
      return () => frames.delete(cb);
    },
    setGridForced(forced: boolean) {
      this.grid = forced;
    },
    setZoningView(on: boolean) {
      this.zoning = on;
    },
    setHoverFrame(rect: TileRect | null) {
      this.hoverFrame = rect;
    },
    showPreview(tiles: PreviewTiles | null) {
      this.shown = tiles;
    },
  } satisfies ToolView & Record<string, unknown>;
  const tools = new ToolController(session, input, view);
  const states: ToolUiState[] = [];
  tools.subscribe((s) => states.push(s));
  const emit = <K extends keyof InputEvents>(type: K, event: InputEvents[K]): void => emitter.emit(type, event);
  const frame = (): void => {
    for (const cb of frames) cb(16);
  };
  const press = (code: string): void => keys.get(code)!({ code } as KeyboardEvent);
  /** LMB drag from a to b through b's row/column (one tileDrag per tile is not needed). */
  const dragTo = (ax: number, ay: number, bx: number, by: number, mods: Partial<TilePointerEvent> = {}): void => {
    emit('tileHover', pointer(ax, ay));
    emit('tileDown', pointer(ax, ay, mods));
    emit('tileDrag', pointer(bx, by, mods));
  };
  return { session, tools, view, states, emit, frame, press, dragTo, keys };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('ToolController', () => {
  it('starts in inspect; hotkeys switch tools and force the grid for build tools', () => {
    const t = setup();
    expect(t.tools.tool).toBe('inspect');
    expect(t.view.grid).toBe(false);
    t.press('KeyR');
    expect(t.tools.tool).toBe('road');
    expect(t.view.grid).toBe(true);
    t.press('Digit2');
    expect(t.tools.tool).toBe('zone-c');
    t.press('Numpad3');
    expect(t.tools.tool).toBe('zone-i');
    // Zone tools show the zoning view (P2-08); other tools hide it.
    expect(t.view.zoning).toBe(true);
    t.press('KeyR');
    expect(t.view.zoning).toBe(false);
    t.press('Numpad3');
    for (const [code, id] of [['Digit4', 'dezone'], ['KeyX', 'bulldoze'], ['KeyP', 'place-coal_plant'], ['KeyU', 'place-water_pump'], ['Digit1', 'zone-r']] as const) {
      t.press(code);
      expect(t.tools.tool).toBe(id);
    }
    t.press('KeyQ');
    expect(t.tools.tool).toBe('inspect');
    expect(t.view.grid).toBe(false);
    expect(t.states.at(-1)?.tool).toBe('inspect');
    expect(() => t.tools.select('nope' as never)).toThrow(RangeError);
  });

  it('previews a road drag once per frame and dispatches the same command on release', () => {
    const t = setup();
    t.tools.select('road');
    const spy = vi.spyOn(t.session, 'preview');
    t.dragTo(5, HIGHWAY_ROW, 5, HIGHWAY_ROW + 3);
    t.emit('tileDrag', pointer(6, HIGHWAY_ROW + 4));
    t.emit('tileDrag', pointer(7, HIGHWAY_ROW + 5));
    expect(spy).not.toHaveBeenCalled(); // throttled to the frame
    t.frame();
    expect(spy).toHaveBeenCalledTimes(1);
    t.frame();
    expect(spy).toHaveBeenCalledTimes(1); // nothing changed

    const preview = t.tools.state.preview!;
    expect(preview.phase).toBe('drag');
    // Longer axis (y: 5) first, then x (2): the highway tile is free, 7 new tiles.
    expect(preview.okTiles).toHaveLength(7);
    expect(preview.result.cost).toBe(70);
    expect(t.view.shown?.ok).toEqual(preview.okTiles);
    expect(t.tools.state.dragging).toBe(true);

    const before = t.session.state.economy.funds;
    t.emit('tileUp', pointer(7, HIGHWAY_ROW + 5));
    expect(before - t.session.state.economy.funds).toBe(preview.result.cost);
    expect(t.tools.lastAction?.cmd).toEqual(preview.cmd);
    for (const i of preview.okTiles) expect(t.session.state.world.road[i]).toBe(RoadType.Road);
    expect(t.session.state.world.road[at(5, HIGHWAY_ROW + 5)]).toBe(RoadType.Road);
    t.frame();
    expect(t.tools.state.dragging).toBe(false);
  });

  it('Shift mid-drag swaps the corner of the road', () => {
    const t = setup();
    t.tools.select('road');
    t.dragTo(2, 10, 6, 12);
    t.frame();
    expect(t.tools.state.preview?.okTiles).toContain(at(6, 10));
    t.emit('tileDrag', pointer(6, 12, { shift: true }));
    t.frame();
    expect(t.tools.state.preview?.okTiles).toContain(at(2, 12));
    expect(t.tools.state.preview?.okTiles).not.toContain(at(6, 10));
  });

  it('frames the drag rectangle of area tools and the hovered tile otherwise', () => {
    const t = setup();
    t.tools.select('zone-r');
    t.emit('tileHover', pointer(3, 9));
    t.frame();
    expect(t.view.hoverFrame).toEqual({ x: 3, y: 9, w: 1, h: 1 });
    expect(t.tools.state.preview?.phase).toBe('hover');
    t.dragTo(6, 12, 3, 9);
    t.frame();
    expect(t.view.hoverFrame).toEqual({ x: 3, y: 9, w: 4, h: 4 });
    t.tools.select('place-coal_plant');
    t.emit('tileHover', pointer(8, 8));
    t.frame();
    expect(t.view.hoverFrame).toBeNull(); // the yellow footprint outline replaces it
    const plant = placeableSpec(PLACED_KIND['place-coal_plant']!);
    expect(t.view.shown?.outline).toEqual({ x: 8, y: 8, w: plant.w, h: plant.h });
    expect(plant).toMatchObject({ kind: 'coal_plant', w: 4, h: 4 });
  });

  it('zone over the highway: red tiles match the issues; only the rest is zoned', () => {
    const t = setup();
    t.tools.select('zone-r');
    t.dragTo(4, HIGHWAY_ROW - 1, 6, HIGHWAY_ROW + 1);
    t.frame();
    const p = t.tools.state.preview!;
    expect(p.badTiles).toEqual(p.result.issues.find((i) => i.code === 'on_road')?.tiles);
    expect(p.badTiles).toHaveLength(3);
    expect(t.view.shown?.bad).toEqual(p.badTiles);
    t.emit('tileUp', pointer(6, HIGHWAY_ROW + 1));
    expect(t.session.state.world.zone[at(4, HIGHWAY_ROW - 1)]).toBe(ZoneType.R);
    expect(t.session.state.world.zone[at(4, HIGHWAY_ROW)]).toBe(ZoneType.None);
  });

  it('zone lots beyond road reach go to the view as amber; a road built under a held drag turns them green', () => {
    const t = setup(10_000);
    const R = BALANCE.roads.accessRadius;
    t.tools.select('zone-r');
    t.dragTo(10, HIGHWAY_ROW + R, 12, HIGHWAY_ROW + R + 2);
    t.frame();
    const p = t.tools.state.preview!;
    expect(p.warnTiles).toHaveLength(6);
    expect(p.okTiles).toHaveLength(3);
    expect(t.view.shown).toMatchObject({ ok: p.okTiles, warn: p.warnTiles, bad: [] });
    // A road down to the far row while the drag is held (another command applied while paused): the
    // access layer is current right after it, the next frame re-validates against it.
    const path = Array.from({ length: R + 2 }, (_, k) => ({ x: 9, y: HIGHWAY_ROW + 1 + k }));
    expect(t.session.dispatch({ type: 'buildRoad', path }).ok).toBe(true);
    t.frame();
    const after = t.tools.state.preview!;
    expect(after.warnTiles).toEqual([]);
    expect(after.okTiles).toHaveLength(9);
    expect(t.view.shown?.warn).toEqual([]);
    // The release zones and charges what the preview showed.
    const funds = t.session.state.economy.funds;
    t.emit('tileUp', pointer(12, HIGHWAY_ROW + R + 2));
    expect(funds - t.session.state.economy.funds).toBe(after.result.cost);
    expect(t.session.state.world.zone[at(12, HIGHWAY_ROW + R + 2)]).toBe(ZoneType.R);
  });

  it('zones at the chosen density: the preview reprices at once, the release pays what it showed', () => {
    const t = setup();
    expect(t.tools.zoneDensity).toBe('low');
    expect(t.states.at(-1)?.zoneDensity).toBe('low');
    t.tools.select('zone-r');
    t.dragTo(2, 2, 4, 3); // 6 grass tiles
    t.frame();
    expect(t.tools.state.preview?.result.cost).toBe(6 * BALANCE.money.zoneCost.low);

    t.tools.setZoneDensity('high');
    expect(t.tools.tool).toBe('zone-r');
    expect(t.tools.state.dragging).toBe(true); // the drag goes on
    expect(t.states.at(-1)?.zoneDensity).toBe('high');
    const preview = t.tools.state.preview!;
    expect(preview.cmd).toMatchObject({ type: 'zone', zone: 'R', density: 'high' });
    expect(preview.result.cost).toBe(6 * BALANCE.money.zoneCost.high);

    const before = t.session.state.economy.funds;
    t.emit('tileUp', pointer(4, 3));
    expect(before - t.session.state.economy.funds).toBe(preview.result.cost);
    expect(t.session.state.world.zone[at(3, 3)]).toBe(ZoneType.R);
    expect(t.session.state.world.density[at(3, 3)]).toBe(DensityCode.high);

    // The choice outlives other tools; the same zone and density again is free.
    t.tools.select('road');
    t.tools.select('zone-r');
    expect(t.tools.zoneDensity).toBe('high');
    t.dragTo(2, 2, 4, 3);
    t.frame();
    expect(t.tools.state.preview?.result.cost).toBe(0);

    // Another density over the empty lots of the same zone changes them and is paid by the target price.
    t.tools.setZoneDensity('medium');
    expect(t.tools.state.preview?.result.cost).toBe(6 * BALANCE.money.zoneCost.medium);
    t.emit('tileUp', pointer(4, 3));
    expect(t.session.state.world.density[at(2, 2)]).toBe(DensityCode.medium);

    const published = t.states.length;
    t.tools.setZoneDensity('medium'); // no change, nothing published
    expect(t.states).toHaveLength(published);
    expect(() => t.tools.setZoneDensity('none' as never)).toThrow(RangeError);
  });

  it('RMB click cancels the drag: the release applies nothing', () => {
    const t = setup();
    t.tools.select('road');
    t.dragTo(1, 10, 8, 10);
    t.frame();
    t.emit('rightClick', pointer(8, 10));
    t.emit('tileDrag', pointer(9, 10));
    t.emit('tileUp', pointer(9, 10));
    expect(t.session.commandLog).toHaveLength(0);
    expect(t.tools.lastAction).toBeNull();
    t.frame();
    expect(t.tools.state.dragging).toBe(false);
  });

  it('RMB click without a drag returns to inspect and keeps the selection', () => {
    const t = setup();
    t.emit('tileDown', pointer(4, 4));
    t.emit('tileUp', pointer(4, 4));
    expect(t.session.selectedTile).toEqual({ x: 4, y: 4 });
    t.tools.select('place-coal_plant');
    t.emit('rightClick', pointer(8, 10));
    expect(t.tools.tool).toBe('inspect');
    t.emit('rightClick', pointer(8, 10)); // in inspect: nothing more
    expect(t.tools.tool).toBe('inspect');
    expect(t.session.selectedTile).toEqual({ x: 4, y: 4 });
    expect(t.session.commandLog).toHaveLength(0);
  });

  it('Esc cancels the drag, then returns to inspect, then clears the selection', () => {
    const t = setup();
    t.tools.select('bulldoze');
    t.dragTo(1, 10, 3, 12);
    t.press('Escape');
    expect(t.tools.tool).toBe('bulldoze');
    t.emit('tileUp', pointer(3, 12));
    expect(t.tools.lastAction).toBeNull();
    t.press('Escape');
    expect(t.tools.tool).toBe('inspect');
    expect(t.view.grid).toBe(false);

    t.emit('tileDown', pointer(4, 5));
    t.emit('tileUp', pointer(4, 5));
    expect(t.session.selectedTile).toEqual({ x: 4, y: 5 });
    t.frame();
    expect(t.view.shown?.outline).toEqual({ x: 4, y: 5, w: 1, h: 1 });
    t.press('Escape');
    expect(t.session.selectedTile).toBeNull();
    t.frame();
    expect(t.view.shown).toBeNull();
  });

  it('inspect outlines the whole building of the selected tile', () => {
    const t = setup();
    stampBuilding(t.session.state, { x: 10, y: 10, w: 2, h: 2 });
    t.emit('tileDown', pointer(11, 10));
    t.frame();
    expect(t.view.shown?.outline).toEqual({ x: 10, y: 10, w: 2, h: 2 });
  });

  it('not enough money: red preview, nothing applied, the reason stays for 1.5 s', () => {
    vi.useFakeTimers();
    const t = setup(30);
    t.tools.select('zone-i');
    t.dragTo(0, 10, 3, 12);
    t.frame();
    const p = t.tools.state.preview!;
    expect(p.issue).toBe('insufficient_funds');
    expect(p.result.cost).toBe(12 * BALANCE.money.zoneCost.low);
    expect(p.badTiles).toHaveLength(12);
    t.emit('tileUp', pointer(3, 12));
    expect(t.session.state.economy.funds).toBe(30);
    t.frame();
    expect(t.tools.state.notice).toMatchObject({ issue: 'insufficient_funds', at: { x: 30, y: 120 } });
    vi.advanceTimersByTime(NOTICE_MS - 10);
    expect(t.tools.state.notice).not.toBeNull();
    vi.advanceTimersByTime(20);
    expect(t.tools.state.notice).toBeNull();
  });

  it('re-validates a held drag when the world or the funds change under it', () => {
    const t = setup(100);
    t.tools.select('road');
    t.dragTo(1, 12, 6, 12);
    t.frame();
    expect(t.tools.state.preview?.severity).toBe('ok');
    // Something else spends the money (another command applied while paused).
    t.session.dispatch({ type: 'zone', zone: 'R', rect: { x: 0, y: 20, w: 10, h: 1 } });
    t.frame();
    expect(t.tools.state.preview?.issue).toBe('insufficient_funds');
  });

  it("the tooltip's month result counts this month's builds: a second clinic starts from the first one's upkeep (P3-18 observation 2)", () => {
    const t = setup(50_000);
    const upkeep = placeableSpec('clinic').upkeep;
    t.tools.select('place-clinic');
    t.emit('tileHover', pointer(2, HIGHWAY_ROW - 2));
    t.frame();
    const first = t.tools.state.preview!;
    expect(first.severity).not.toBe('blocked');
    expect(first.monthNet).toBe(openMonthNet(t.session.state));
    expect(first.monthNet).toBe(openMonthView(t.session.state).operatingNet);
    t.emit('tileDown', pointer(2, HIGHWAY_ROW - 2));
    t.emit('tileUp', pointer(2, HIGHWAY_ROW - 2));
    expect(t.session.state.buildings.some((b) => b.kind === 'clinic')).toBe(true);
    t.emit('tileHover', pointer(8, HIGHWAY_ROW - 2));
    t.frame();
    const second = t.tools.state.preview!;
    expect(second.monthNet).toBe(first.monthNet! - upkeep);
    expect(second.monthNet).toBe(openMonthNet(t.session.state));
  });

  it('a new game drops the gesture', () => {
    const t = setup();
    t.tools.select('road');
    t.dragTo(1, 12, 6, 12);
    t.session.replaceState(blankGame());
    t.emit('tileUp', pointer(6, 12));
    expect(t.tools.lastAction).toBeNull();
  });

  it('moves the tooltip with the pointer without re-validating', () => {
    const t = setup();
    t.tools.select('road');
    t.emit('tileHover', pointer(3, 3));
    t.frame();
    const spy = vi.spyOn(t.session, 'preview');
    t.emit('pointerMove', { ...pointer(3, 3), screenX: 33, screenY: 34 });
    t.frame();
    expect(spy).not.toHaveBeenCalled();
    expect(t.tools.state.cursor).toEqual({ x: 33, y: 34 });
    t.emit('tileHover', null);
    t.frame();
    expect(t.tools.state.preview).toBeNull();
    expect(t.tools.state.cursor).toBeNull();
  });

  it('families (P2-09, P3-13): a family key picks its last tool, pressed again the next one', () => {
    const t = setup();
    t.press('KeyC');
    expect(t.tools.tool).toBe('place-police_station'); // the police family starts on the station
    expect(t.view.grid).toBe(true);
    t.press('KeyC');
    expect(t.tools.tool).toBe('place-police_headquarters');
    t.press('KeyC');
    expect(t.tools.tool).toBe('place-police_post'); // round
    t.press('KeyP');
    expect(t.tools.tool).toBe('place-coal_plant');
    t.press('KeyP');
    expect(t.tools.tool).toBe('place-oil_plant');
    t.tools.select('place-secondary_school');
    t.press('KeyK');
    expect(t.tools.tool).toBe('place-park');
    t.press('KeyE'); // back to the family: its last tool, not the next one
    expect(t.tools.tool).toBe('place-secondary_school');
    expect(t.states.at(-1)?.families).toMatchObject({ police: 'place-police_post', power: 'place-oil_plant', parks: 'place-park', education: 'place-secondary_school', waste: 'landfill' });
    t.press('KeyF');
    expect(t.tools.tool).toBe('place-fire_station');
    t.press('KeyH');
    expect(t.tools.tool).toBe('place-clinic');
    t.press('KeyU');
    expect(t.tools.tool).toBe('place-water_pump');
    t.tools.selectFamily('waste');
    expect(t.tools.tool).toBe('landfill');
    expect(t.view.zoning).toBe(true); // landfill zoning shows the zoning view
    t.press('KeyB');
    expect(t.tools.tool).toBe('place-recycling_center');
    expect(t.view.zoning).toBe(false);
    expect(() => t.tools.selectFamily('nope' as never)).toThrow(RangeError);
  });

  it('density keys step the density only while a tool that uses it is active; the brush shows the zoning view', () => {
    const t = setup();
    t.press('Equal');
    expect(t.tools.zoneDensity).toBe('low'); // inspect: the picker is not on screen
    t.press('Digit5');
    expect(t.tools.tool).toBe('density');
    expect(t.view.zoning).toBe(true);
    t.press('Equal');
    expect(t.tools.zoneDensity).toBe('medium');
    t.press('NumpadAdd');
    t.press('Equal');
    expect(t.tools.zoneDensity).toBe('high'); // no wrap
    t.press('Minus');
    expect(t.tools.zoneDensity).toBe('medium');
    t.press('Digit1');
    t.press('NumpadSubtract');
    t.press('Minus');
    expect(t.tools.zoneDensity).toBe('low');
    expect(t.states.at(-1)?.zoneDensity).toBe('low');
  });

  it('a civic building: the preview carries the outlook and the reach, the click pays what it showed', () => {
    const t = setup();
    t.tools.selectFamily('fire'); // its first: the fire station
    t.emit('tileHover', pointer(10, HIGHWAY_ROW + 1));
    t.frame();
    const p = t.tools.state.preview!;
    expect(p.cmd).toEqual({ type: 'placeBuilding', kind: 'fire_station', x: 10, y: HIGHWAY_ROW + 1 });
    expect(p.info?.type).toBe('placement');
    // Fire works without power and water (P3-06): no warning; its effect line is the fire field's.
    expect(p.warnings).toEqual([]);
    expect(p.info?.type === 'placement' && p.info.effect?.type).toBe('fire');
    expect(t.view.shown?.area).toEqual(p.reach);
    expect(p.reach).not.toBeNull();
    expect(t.view.hoverFrame).toBeNull();

    const before = t.session.state.economy.funds;
    t.emit('tileDown', pointer(10, HIGHWAY_ROW + 1));
    t.emit('tileUp', pointer(10, HIGHWAY_ROW + 1));
    expect(before - t.session.state.economy.funds).toBe(p.result.cost);
    expect(p.result.cost).toBe(placeableSpec('fire_station').cost);
    expect(t.session.state.buildings.at(-1)).toMatchObject({ kind: 'fire_station', state: 'construction' });
  });

  it('a service building over houses (P2-D53): red with the reason; Shift on the hover turns it into the replace preview, the Shift click replaces', () => {
    vi.useFakeTimers();
    const t = setup();
    const { state } = t.session;
    t.session.dispatch({ type: 'zone', rect: { x: 10, y: 10, w: 2, h: 2 }, zone: 'R' });
    stampBuilding(state, { x: 10, y: 10 });
    stampBuilding(state, { x: 11, y: 11, stage: 2 });
    t.press('KeyE'); // education: the primary school, 2×2 over the four lots
    expect(t.tools.tool).toBe('place-primary_school');
    t.emit('tileHover', pointer(10, 10));
    t.frame();
    expect(t.tools.state.preview).toMatchObject({ issue: 'buildings_in_way', severity: 'blocked', demolishTiles: [] });
    expect(t.view.shown?.bad).toEqual([at(10, 10), at(11, 11)]);
    // A plain click: refused with the reason, nothing demolished.
    t.emit('tileDown', pointer(10, 10));
    t.emit('tileUp', pointer(10, 10));
    expect(t.tools.lastAction?.result.ok).toBe(false);
    t.frame();
    expect(t.tools.state.notice).toMatchObject({ issue: 'buildings_in_way' });
    expect(state.buildings).toHaveLength(2);

    // Shift held over the same tile (the input re-sends the hover): the replace preview.
    t.emit('tileHover', pointer(10, 10, { shift: true }));
    t.frame();
    const p = t.tools.state.preview!;
    expect(p.cmd).toEqual({ type: 'placeBuilding', kind: 'primary_school', x: 10, y: 10, replace: true });
    expect(p).toMatchObject({ severity: 'ok', issue: null });
    expect(p.result.cost).toBe(placeableSpec('primary_school').cost + 10 + 20);
    expect(t.view.shown?.demolish).toEqual([at(10, 10), at(11, 11)]);
    expect(t.view.shown?.ok).toEqual([at(11, 10), at(10, 11)]);
    const before = state.economy.funds;
    t.emit('tileDown', pointer(10, 10, { shift: true }));
    t.emit('tileUp', pointer(10, 10, { shift: true }));
    expect(before - state.economy.funds).toBe(p.result.cost);
    expect(state.buildings.map((b) => b.kind)).toEqual(['primary_school']);
  });

  it('hovering, previewing and cancelling never charge; without money the tool is chosen, the click refused with its reason', () => {
    vi.useFakeTimers();
    const funds = placeableSpec('clinic').cost - 1; // short of the clinic, enough for the landfill drag
    const t = setup(funds);
    t.press('KeyH');
    expect(t.tools.tool).toBe('place-clinic'); // choosing is free
    t.emit('tileHover', pointer(10, HIGHWAY_ROW + 1));
    t.frame();
    t.frame();
    expect(t.tools.state.preview?.issue).toBe('insufficient_funds');
    t.emit('tileDown', pointer(10, HIGHWAY_ROW + 1));
    t.emit('rightClick', pointer(10, HIGHWAY_ROW + 1)); // cancelled
    t.emit('tileUp', pointer(10, HIGHWAY_ROW + 1));
    expect(t.tools.lastAction).toBeNull();
    t.emit('tileDown', pointer(10, HIGHWAY_ROW + 1));
    t.emit('tileUp', pointer(10, HIGHWAY_ROW + 1));
    expect(t.tools.lastAction?.result.ok).toBe(false);
    expect(t.session.state.economy.funds).toBe(funds);
    expect(t.session.state.buildings).toHaveLength(0);
    t.frame();
    expect(t.tools.state.notice).toMatchObject({ issue: 'insufficient_funds' });
    // A landfill drag cancelled with Esc: nothing zoned, nothing paid.
    t.tools.selectFamily('waste');
    t.dragTo(10, 12, 12, 14);
    t.frame();
    expect(t.tools.state.preview?.result.cost).toBe(9 * BALANCE.money.landfill.zoneCost);
    t.press('Escape');
    t.emit('tileUp', pointer(12, 14));
    expect(t.session.state.world.zone[at(11, 13)]).toBe(ZoneType.None);
    expect(t.session.state.economy.funds).toBe(funds);
  });

  it('the density brush paints the chosen density over a built lot; its preview names the change', () => {
    const t = setup();
    t.session.dispatch({ type: 'zone', zone: 'R', rect: { x: 2, y: 8, w: 3, h: 1 }, density: 'high' });
    // Just above what low density allows (P5-02: R low 1–3).
    const stage = (maxStageOf('R', 'low') + 1) as BuildingStage;
    stampBuilding(t.session.state, { x: 3, y: 8, stage });
    t.tools.select('density');
    t.dragTo(2, 8, 4, 8);
    t.frame();
    const p = t.tools.state.preview!;
    expect(p.cmd).toEqual({ type: 'setZoneDensity', rect: { x: 2, y: 8, w: 3, h: 1 }, density: 'low' });
    expect(p.info).toMatchObject({ type: 'density', change: { lowered: 3, aboveLimit: 1 } });
    const before = t.session.state.economy.funds;
    t.emit('tileUp', pointer(4, 8));
    expect(before - t.session.state.economy.funds).toBe(p.result.cost);
    expect(t.session.state.world.density[at(3, 8)]).toBe(DensityCode.low);
    expect(t.session.state.buildings.at(-1)).toMatchObject({ x: 3, y: 8, stage });
  });

  it('dispose unbinds keys and clears the view', () => {
    const t = setup();
    t.tools.select('road');
    t.tools.dispose();
    expect(t.keys.size).toBe(0);
    expect(t.view.grid).toBe(false);
    expect(t.view.shown).toBeNull();
  });
});

describe('ToolController memo of the moment (P2-D55)', () => {
  /** A paused controller with the police tool over a row of houses and no station (the anchor 14, 9 reaches them all). */
  function town() {
    const t = setup(100_000);
    t.session.dispatch({ type: 'zone', zone: 'R', rect: { x: 2, y: HIGHWAY_ROW + 1, w: 12, h: 1 }, density: 'low' });
    for (let x = 2; x < 14; x += 2) stampBuilding(t.session.state, { x, y: HIGHWAY_ROW + 1 });
    t.tools.select('place-police_station');
    return t;
  }
  const effectAt = (t: ReturnType<typeof setup>, x: number, y: number) => {
    t.emit('tileHover', pointer(x, y));
    t.frame();
    const info = t.tools.state.preview?.info;
    return info?.type === 'placement' ? info.effect : null;
  };

  it('paused: an anchor computed once while the city stays; any change starts a new moment', () => {
    const t = town();
    const first = effectAt(t, 14, 9);
    // Police has no places (P3-05): the homes whose crime its field would cut.
    expect(first).toMatchObject({ type: 'police', gain: { homes: 6, residents: 6 * capacityOf({ kind: 'R', stage: 1, w: 1, h: 1 }) } });
    effectAt(t, 20, 9);
    expect(effectAt(t, 14, 9)).toBe(first); // the same object: kept
    t.session.dispatch({ type: 'buildRoad', path: [{ x: 0, y: 12 }] });
    const next = effectAt(t, 14, 9);
    expect(next).not.toBe(first);
    expect(next).toEqual(first);
  });

  it('running: kept up to MEMO_MAX_AGE_MS across ticks; the player\'s own placement shows with the next tick', () => {
    const t = town();
    t.session.setSpeed(1);
    const first = effectAt(t, 14, 9);
    t.session.step(1);
    effectAt(t, 20, 9);
    expect(effectAt(t, 14, 9)).toBe(first);
    for (let ms = 0; ms < MEMO_MAX_AGE_MS; ms += 16) t.frame();
    t.session.step(1);
    effectAt(t, 20, 9);
    const aged = effectAt(t, 14, 9);
    expect(aged).not.toBe(first);
    expect(aged).toEqual(first);
    // A station placed by click while running: queued, then applied by the next tick, and the effect follows.
    t.emit('tileHover', pointer(4, HIGHWAY_ROW + 2));
    t.emit('tileDown', pointer(4, HIGHWAY_ROW + 2));
    t.emit('tileUp', pointer(4, HIGHWAY_ROW + 2));
    expect(t.session.pendingCommands).toHaveLength(1);
    expect(effectAt(t, 14, 9)).toBe(aged); // not applied yet: still true
    t.session.step(1);
    t.session.state.buildings.at(-1)!.state = 'active';
    t.session.state.world.power[at(4, HIGHWAY_ROW + 2)] = 1;
    t.session.state.world.water[at(4, HIGHWAY_ROW + 2)] = 1;
    effectAt(t, 20, 9);
    expect(effectAt(t, 14, 9)).toMatchObject({ type: 'police', gain: { homes: 0, inReach: 6 } });
  });
});
