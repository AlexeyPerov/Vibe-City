import { describe, expect, it } from 'vitest';
import { BALANCE } from '../core/config/balance.ts';
import { stampBuilding } from '../core/rules/test-helpers.ts';
import { troubleTown } from '../core/sim/diagnostics-fixtures.ts';
import { explainDemand } from '../core/sim/economy.ts';
import { buildingDesirability, occupancyShare, occupantsOf } from '../core/sim/developers.ts';
import { createNewGame } from '../core/state.ts';
import type { Speed } from './loop.ts';
import type { SaveFile } from '../persistence/format.ts';
import { saveMetaOf } from '../persistence/slots.ts';
import type { SaveStore } from '../persistence/store.ts';
import { SaveManager } from './saves.ts';
import { GameSession } from './session.ts';
import { TOOL_FAMILIES, type ToolFamily, type ToolId, type ToolUiState } from './tools/index.ts';
import type { MapView, OverlayMode } from '../render/overlay-modes.ts';
import { DETAILS_INTERVAL_MS, NOTIFICATION_LOG_SIZE, randomSeed, RANDOM_SEED_MAX, UiBridge, type UiSnapshot } from './ui-bridge.ts';

/** Funds of a new city (`createNewGame`). */
const START = BALANCE.economy.startingFunds;
/** Zoning 2×2 tiles at the default (low) density. */
const ZONED = 4 * BALANCE.money.zoneCost.low;

function setup(speed: Speed = 1) {
  const session = new GameSession(createNewGame({ seed: 5, name: 'Testville' }), { speed });
  const bridge = new UiBridge(session);
  const published: UiSnapshot[] = [];
  bridge.subscribe((s) => published.push(s));
  published.length = 0; // drop the immediate call of `subscribe`
  return { session, bridge, published };
}

/** A tool store whose active tool the test switches. */
function fakeTools() {
  let listener: ((s: ToolUiState) => void) | null = null;
  const families = Object.fromEntries(TOOL_FAMILIES.map((f) => [f.id, f.first])) as Record<ToolFamily, ToolId>;
  const state = (tool: ToolId): ToolUiState => ({ tool, zoneDensity: 'low', families, dragging: false, preview: null, cursor: null, notice: null });
  return {
    store: {
      subscribe(run: (s: ToolUiState) => void) {
        listener = run;
        run(state('inspect'));
        return () => (listener = null);
      },
    },
    select: (tool: ToolId) => listener?.(state(tool)),
  };
}

describe('UiBridge snapshot', () => {
  it('shows the session: city, date, money, taxes, demand, resources', () => {
    const { bridge } = setup();
    const s = bridge.snapshot;
    expect(s).toMatchObject({
      name: 'Testville',
      seed: 5,
      mapSize: 64,
      tick: 0,
      date: { day: 1, month: 1, year: 2000 },
      speed: 1,
      funds: START,
      monthNet: null,
      population: 0,
      taxRates: { R: 9, C: 9, I: 9 },
      lastMonth: null,
      history: [],
      power: { supply: 0, demand: 0 },
      water: { supply: 0, demand: 0 },
      selectedTile: null,
      selected: null,
      notifications: [],
    });
  });

  it('counts population and jobs live from the buildings standing now', () => {
    const { session, bridge } = setup(0);
    const home = stampBuilding(session.state, { x: 10, y: 10, kind: 'R', stage: 2 });
    const shop = stampBuilding(session.state, { x: 12, y: 10, kind: 'C', stage: 1 });
    stampBuilding(session.state, { x: 14, y: 10, kind: 'R', state: 'construction' });
    bridge.refresh();
    // P5-03: capacity × occupancy (the desirability of the lot for its type, AP-55); half the residents work (AP-40).
    const live = (b: typeof home): number => occupantsOf(b, occupancyShare(buildingDesirability(session.state, b)));
    expect(bridge.snapshot.population).toBe(live(home));
    expect(live(home)).toBeGreaterThan(0);
    expect(bridge.snapshot.jobs).toBe(live(shop));
    expect(bridge.snapshot.workforce).toBe(Math.round(live(home) / 2));
    expect(bridge.snapshot.stats.population).toBe(0); // the monthly record lags until the month closes
  });

  it('explains demand (UX review Medium 5): the live city, the bars as they are, a tax change at once', () => {
    const { session, bridge } = setup(0);
    stampBuilding(session.state, { x: 10, y: 10, kind: 'R', stage: 3 });
    session.step(30);
    bridge.refresh();
    const why = bridge.snapshot.demandWhy;
    expect(why).toEqual(explainDemand(session.state));
    expect(why.population).toBe(bridge.snapshot.population);
    for (const z of ['R', 'C', 'I'] as const) expect(why.zones[z].now).toBe(bridge.snapshot.demand[z]);
    // A tax change is a HUD command: the next close's tax term shows in the snapshot that follows it.
    bridge.setTaxRate('I', 15);
    expect(bridge.snapshot.demandWhy.zones.I.taxRate).toBe(15);
    expect(bridge.snapshot.demandWhy.zones.I.terms.find((t) => t.key === 'tax')!.value).toBeLessThan(0);
  });

  it('reports the last closed month and its net', () => {
    const { session, bridge } = setup(0);
    session.step(30);
    bridge.refresh();
    const s = bridge.snapshot;
    expect(s.lastMonth).not.toBeNull();
    expect(s.history).toHaveLength(1);
    expect(s.monthNet).toBe(s.funds - START);
    expect(s.date).toMatchObject({ day: 1, month: 2 });
  });

  it('hands out copies, never live state', () => {
    const { session, bridge } = setup(0);
    session.step(30);
    bridge.refresh();
    bridge.snapshot.taxRates.R = 99;
    bridge.snapshot.history[0]!.funds = -1;
    expect(session.state.economy.taxRates.R1).toBe(90);
    expect(session.state.economy.history[0]!.funds).not.toBe(-1);
  });
});

describe('UiBridge updates', () => {
  it('publishes at most every 100 ms while the simulation runs, and only when something changed', () => {
    const { session, bridge, published } = setup(1);
    expect(bridge.update(1000)).toBe(false); // nothing changed yet
    session.step(1);
    expect(bridge.update(1000)).toBe(true);
    session.step(1);
    expect(bridge.update(1050)).toBe(false); // too soon
    expect(bridge.update(1100)).toBe(true);
    expect(published.map((s) => s.tick)).toEqual([1, 2]);
    expect(bridge.update(1300)).toBe(false); // nothing new
  });

  it('notices speed changes made elsewhere (hotkeys)', () => {
    const { session, bridge } = setup(1);
    session.setSpeed(3);
    expect(bridge.update(0)).toBe(true);
    expect(bridge.snapshot.speed).toBe(3);
  });

  it('applies HUD commands and shows them right away', () => {
    const paused = setup(0);
    expect(paused.bridge.setTaxRate('R', 12).ok).toBe(true);
    expect(paused.published.at(-1)?.taxRates.R).toBe(12);

    const running = setup(1);
    running.bridge.setTaxRate('C', 3);
    expect(running.published.at(-1)).toMatchObject({ pendingCommands: 1, taxRates: { C: 9 } });
    running.session.step(1);
    running.bridge.update(0);
    expect(running.bridge.snapshot).toMatchObject({ pendingCommands: 0, taxRates: { C: 3 } });

    paused.bridge.setCityName('  Riverside ');
    expect(paused.bridge.snapshot.name).toBe('Riverside');
    expect(paused.bridge.setCityName('').ok).toBe(false);
  });

  it('a paused HUD command publishes one snapshot, however many reports the session sends (P2-13)', () => {
    const { bridge, published } = setup(0);
    expect(bridge.dispatch({ type: 'zone', rect: { x: 2, y: 2, w: 2, h: 2 }, zone: 'R' }).ok).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0]!.funds).toBe(START - ZONED);
    expect(bridge.setCityName('').ok).toBe(false); // rejected: still one snapshot
    expect(published).toHaveLength(2);
  });

  it('Undo (P2-D52): the snapshot shows what it reverses; a press publishes at once with the money back', () => {
    const paused = setup(0);
    paused.session.dispatch({ type: 'zone', rect: { x: 2, y: 2, w: 2, h: 2 }, zone: 'R' });
    expect(paused.published.at(-1)).toMatchObject({ funds: START - ZONED, undo: { action: { type: 'zone', tiles: 4 }, refund: ZONED } });
    paused.published.length = 0;
    expect(paused.bridge.undo().result).toMatchObject({ ok: true, refund: ZONED });
    expect(paused.published).toHaveLength(1);
    expect(paused.published[0]).toMatchObject({ funds: START, undo: null });

    const running = setup(1);
    running.session.dispatch({ type: 'zone', rect: { x: 2, y: 2, w: 2, h: 2 }, zone: 'R' });
    running.session.step(1);
    running.bridge.undo();
    expect(running.bridge.snapshot).toMatchObject({ pendingCommands: 1, funds: START - ZONED, undo: null });
    running.session.step(1);
    running.bridge.update(0);
    expect(running.bridge.snapshot).toMatchObject({ pendingCommands: 0, funds: START, undo: null });
  });

  it('shows tool commands on a paused map without waiting for the throttle', () => {
    const { session, published } = setup(0);
    session.dispatch({ type: 'zone', rect: { x: 2, y: 2, w: 2, h: 2 }, zone: 'R' });
    expect(published).toHaveLength(1);
    expect(published[0]!.funds).toBe(START - ZONED);
  });

  it('pauses and resumes at the last running speed', () => {
    const { session, bridge } = setup(2);
    bridge.togglePause();
    expect(session.speed).toBe(0);
    bridge.togglePause();
    expect(session.speed).toBe(2);
    session.setSpeed(3); // a hotkey
    bridge.update(0);
    bridge.togglePause();
    bridge.togglePause();
    expect(session.speed).toBe(3);
  });

  it('a system dialog holds the clock and gives its speed back when it closes (P2-D44)', () => {
    const { session, bridge, published } = setup(3);
    const release = bridge.holdClock();
    expect(session.speed).toBe(0);
    expect(published.at(-1)!.speed).toBe(0); // the speed control shows the pause at once
    expect(session.advance(10_000)).toBe(0); // no day passes behind the dialog
    release();
    expect(session.speed).toBe(3);
    release(); // twice is harmless
    expect(session.speed).toBe(3);

    // A new city made while the clock is held runs at the old city's speed, as before.
    const again = bridge.holdClock();
    bridge.newCity({ name: 'Next', seed: 2, size: 32 });
    expect(session.speed).toBe(0);
    again();
    expect(session.state.meta.name).toBe('Next');
    expect(session.speed).toBe(3);

    // Nested holds: the speed comes back with the last one. A paused game stays paused.
    const a = bridge.holdClock();
    const b = bridge.holdClock();
    a();
    expect(session.speed).toBe(0);
    b();
    expect(session.speed).toBe(3);
    bridge.setSpeed(0);
    bridge.holdClock()();
    expect(session.speed).toBe(0);

    // A speed set while the dialog is open (the debug API) is not overridden.
    bridge.setSpeed(2);
    const held = bridge.holdClock();
    session.setSpeed(1);
    held();
    expect(session.speed).toBe(1);
  });

  it('drops the selection when a build tool is picked', () => {
    const session = new GameSession(createNewGame({ seed: 5 }), { speed: 0 });
    const tools = fakeTools();
    const bridge = new UiBridge(session, { tools: tools.store });
    session.selectTile({ x: 3, y: 4 });
    bridge.refresh();
    expect(bridge.snapshot.tool).toBe('inspect');
    expect(bridge.snapshot.selected).toMatchObject({ x: 3, y: 4 });
    tools.select('road');
    expect(session.selectedTile).toBeNull();
    expect(bridge.snapshot).toMatchObject({ tool: 'road', selected: null });
  });

  it('closing the info panel clears the selection and redraws the tool outline at once', () => {
    const session = new GameSession(createNewGame({ seed: 5 }), { speed: 1 });
    let flushed = 0;
    const tools = { ...fakeTools().store, flush: () => (flushed += 1) };
    const bridge = new UiBridge(session, { tools });
    session.selectTile({ x: 3, y: 4 });
    bridge.clearSelection();
    expect(session.selectedTile).toBeNull();
    expect(flushed).toBe(1);
    expect(bridge.snapshot.selected).toBeNull();
  });
});

describe('UiBridge notifications and new city', () => {
  it('keeps the latest notifications with their tile and arrival tick', () => {
    const { session, bridge } = setup(0);
    // 16 zoned tiles far from any road: `no_access` at the end of the month, pointing at the first one.
    session.dispatch({ type: 'zone', rect: { x: 0, y: 0, w: 4, h: 4 }, zone: 'R' });
    session.step(30);
    const n = bridge.snapshot.notifications.find((x) => x.key === 'no_access');
    expect(n).toMatchObject({ severity: 'hint', params: { count: 16 }, tile: { x: 0, y: 0 }, tick: 30 });
  });

  it('caps the log and clears it for a new city', () => {
    const { session, bridge } = setup(0);
    const months = NOTIFICATION_LOG_SIZE + 5;
    for (let m = 0; m < months; m++) {
      session.state.economy.funds = 100; // funds_low every month once its cooldown is cleared
      session.state.cooldowns = {};
      session.step(30);
    }
    const log = bridge.snapshot.notifications;
    expect(log).toHaveLength(NOTIFICATION_LOG_SIZE);
    expect(log.at(-1)!.id - log[0]!.id).toBe(NOTIFICATION_LOG_SIZE - 1);
    expect(log.every((n) => n.key === 'funds_low')).toBe(true);

    bridge.newCity({ name: 'Second', seed: 77, size: 32 });
    expect(bridge.snapshot).toMatchObject({ name: 'Second', seed: 77, mapSize: 32, notifications: [], funds: START });
  });

  it('a load (any replaced state) publishes at once even while running, without the old log', () => {
    const { session, bridge, published } = setup(3);
    session.state.economy.funds = 100;
    session.step(30);
    bridge.update(0);
    expect(bridge.snapshot.notifications.length).toBeGreaterThan(0);
    published.length = 0;
    session.replaceState(createNewGame({ seed: 9, size: 32, name: 'Loaded' }));
    expect(published).toHaveLength(1);
    expect(bridge.snapshot).toMatchObject({ name: 'Loaded', seed: 9, mapSize: 32, tick: 0, notifications: [] });
  });

  it('creates the new city with the time from outside the core', () => {
    const session = new GameSession(createNewGame({ seed: 1 }), { speed: 0 });
    const bridge = new UiBridge(session, { now: () => '2026-11-09T10:00:00.000Z' });
    bridge.newCity({ name: 'Dated', seed: 3, size: 64 });
    expect(session.state.meta).toEqual({ name: 'Dated', seed: 3, createdAt: '2026-11-09T10:00:00.000Z' });
  });

  it('with saves, New City keeps a played city as a previous city first (P2-D57); with nothing to keep it is in play at once', async () => {
    const files = new Map<string, SaveFile>();
    const store: SaveStore = {
      kind: 'browser',
      list: async () => [...files].map(([name, file]) => saveMetaOf(name, file)),
      load: async (name) => files.get(name),
      save: async (name, file) => void files.set(name, file),
      remove: async (name) => void files.delete(name),
    };
    const session = new GameSession(createNewGame({ seed: 1, size: 32, name: 'Old Town' }), { speed: 0 });
    const saves = new SaveManager(session, { store, now: () => '2026-11-14T10:00:00.000Z', startup: { requested: null, loadedFrom: null, error: null } });
    const bridge = new UiBridge(session, { saves });
    const untouched = bridge.newCity({ name: 'Second', seed: 2, size: 32 });
    expect(session.state.meta.name).toBe('Second');
    expect(await untouched).toBeNull();
    session.dispatch({ type: 'setCityName', name: 'Built' });
    const kept = await bridge.newCity({ name: 'Third', seed: 3, size: 32 });
    expect(kept).toMatchObject({ name: 'previous-1', city: 'Built' });
    expect(session.state.meta.name).toBe('Third');
    expect([...files.keys()]).toEqual(['previous-1']);
  });

  it('keeps the New City fires option in the created city (P2-09); on when not given', () => {
    const session = new GameSession(createNewGame({ seed: 1 }), { speed: 0 });
    const bridge = new UiBridge(session);
    bridge.newCity({ name: 'Calm', seed: 3, size: 32, localFires: false });
    expect(session.state.options.localFires).toBe(false);
    expect(session.commandLog).toHaveLength(0); // an option of the new game, not a command
    bridge.newCity({ name: 'Usual', seed: 3, size: 32 });
    expect(session.state.options.localFires).toBe(true);
    bridge.newCity({ name: 'Fiery', seed: 3, size: 32, localFires: true });
    expect(session.state.options.localFires).toBe(true);
  });

  it('draws random seeds from 1 to RANDOM_SEED_MAX', () => {
    expect(randomSeed(() => 0)).toBe(1);
    expect(randomSeed(() => 0.999_999_999)).toBe(RANDOM_SEED_MAX);
    for (let i = 0; i < 100; i++) {
      const seed = randomSeed();
      expect(Number.isInteger(seed) && seed >= 1 && seed <= RANDOM_SEED_MAX).toBe(true);
    }
  });
});

describe('UiBridge overlays (T15)', () => {
  /** An overlay control like the renderer's `OverlayLayer`, without Babylon. */
  function fakeOverlays() {
    const listeners = new Set<(m: OverlayMode) => void>();
    const control = {
      mode: 'none' as OverlayMode,
      view: 'coverage' as MapView,
      setMode(mode: OverlayMode) {
        if (mode === control.mode) return;
        control.mode = mode;
        for (const l of listeners) l(mode);
      },
      setView(view: MapView) {
        control.view = view;
        for (const l of listeners) l(control.mode);
      },
      subscribe(run: (m: OverlayMode) => void) {
        listeners.add(run);
        run(control.mode);
        return () => listeners.delete(run);
      },
    };
    return control;
  }

  it('the snapshot shows the mode; a switch from the HUD or the O key publishes at once', () => {
    const session = new GameSession(createNewGame({ seed: 5 }), { speed: 1 });
    const overlays = fakeOverlays();
    const bridge = new UiBridge(session, { overlays });
    const published: UiSnapshot[] = [];
    bridge.subscribe((s) => published.push(s));
    expect(published.map((s) => s.overlay)).toEqual(['none']);
    bridge.setOverlay('power');
    overlays.setMode('desirability'); // the O key goes to the layer directly
    bridge.setOverlay('none');
    expect(published.map((s) => s.overlay)).toEqual(['none', 'power', 'desirability', 'none']);
    bridge.dispose();
    overlays.setMode('water');
    expect(published).toHaveLength(4);
  });

  it('without the renderer there is no overlay', () => {
    const { bridge } = setup();
    bridge.setOverlay('power');
    expect(bridge.snapshot.overlay).toBe('none');
  });
});

/**
 * The trouble town with its clinic short of places and service gaps as warnings. P5-02: SC4 lot capacities (AP-47) —
 * its 26 small houses ask for fewer patients than 50 places and stay below the penalty ramp, so the clinic goes down
 * to 1 % (5 places) and the monthly population record to the end of the ramp.
 */
function crowdedTown(): ReturnType<typeof troubleTown> {
  const town = troubleTown();
  town.hospital.funding = 1;
  town.state.stats.population = BALANCE.desirability.shortageRamp.to;
  return town;
}

describe('UiBridge city summary and alerts (P2-11)', () => {
  it('the summary is in the snapshot only while its panel is open; the count is always there', () => {
    const session = new GameSession(crowdedTown().state, { speed: 0 });
    const bridge = new UiBridge(session);
    expect(bridge.snapshot.issues).toBeNull();
    expect(bridge.snapshot.issueSummary.count).toBeGreaterThan(0);
    const off = bridge.watch('issues');
    const issues = bridge.snapshot.issues!;
    expect(issues.map((p) => p.code)).toContain('service_over_capacity');
    expect(bridge.snapshot.issueSummary.count).toBe(issues.filter((p) => p.severity !== 'info').length);
    off();
    bridge.refresh();
    expect(bridge.snapshot.issues).toBeNull();
    bridge.dispose();
  });

  it('while running, the summary and the inspector are rebuilt at most every DETAILS_INTERVAL_MS; a HUD action at once (P2-13)', () => {
    const town = troubleTown();
    const session = new GameSession(town.state, { speed: 1 });
    const bridge = new UiBridge(session);
    const off = bridge.watch('issues');
    const house = town.state.buildings.find((b) => b.kind === 'R' && b.state === 'active')!;
    session.selectTile({ x: house.x, y: house.y });
    session.step(1);
    expect(bridge.update(1000)).toBe(true);
    const first = bridge.snapshot;
    expect(first.selected?.x).toBe(house.x);
    session.step(1);
    expect(bridge.update(1100)).toBe(true);
    // A newer snapshot (date) with the same details: the allocation was not run again.
    expect(bridge.snapshot.tick).toBe(first.tick + 1);
    expect(bridge.snapshot.issues).toBe(first.issues);
    expect(bridge.snapshot.selected).toBe(first.selected);
    session.step(1);
    expect(bridge.update(1000 + DETAILS_INTERVAL_MS)).toBe(true);
    expect(bridge.snapshot.selected).not.toBe(first.selected);
    expect(bridge.snapshot.issues).toEqual(first.issues);
    // Another selection, or a HUD command, does not wait.
    const reused = bridge.snapshot;
    session.step(1);
    session.selectTile(null);
    expect(bridge.update(1000 + DETAILS_INTERVAL_MS + 100)).toBe(true);
    expect(bridge.snapshot.selected).toBeNull();
    bridge.setFunding('police', 50);
    expect(bridge.snapshot.issues).not.toBe(reused.issues);
    off();
    bridge.dispose();
  });

  it('a paused edit leaves the summary count as it was until an update ranks it again, at most every DETAILS_INTERVAL_MS (P2-13)', () => {
    const town = crowdedTown();
    const session = new GameSession(town.state, { speed: 0 });
    const bridge = new UiBridge(session);
    const before = bridge.snapshot.issueSummary;
    const bulldoze = (b: { x: number; y: number }) => session.dispatch({ type: 'bulldoze', rect: { x: b.x, y: b.y, w: 1, h: 1 } });
    expect(bulldoze(town.hospital).ok).toBe(true); // the short hospital goes: one problem less
    expect(bridge.snapshot.issueSummary).toEqual(before); // the edit's own snapshot did not rank again
    expect(bridge.update(1000)).toBe(true);
    const after = bridge.snapshot.issueSummary;
    expect(after.count).toBeLessThan(before.count);
    expect(bulldoze(town.park).ok).toBe(true); // the park without a road goes too
    expect(bridge.update(1100)).toBe(true);
    expect(bridge.snapshot.issueSummary).toEqual(after); // too soon
    expect(bridge.update(1000 + DETAILS_INTERVAL_MS)).toBe(true);
    expect(bridge.snapshot.issueSummary.count).toBeLessThan(after.count);
    expect(bridge.update(2000)).toBe(false); // ranked: nothing left to publish
    bridge.dispose();
  });

  it('a month close turns a new cause into one alert with its tile; a loaded city is the silent baseline', () => {
    const town = troubleTown();
    town.school.funding = 100; // only the police station stands unfunded
    const session = new GameSession(town.state, { speed: 0 });
    const bridge = new UiBridge(session);
    session.step(BALANCE.time.daysPerMonth);
    // What was wrong at the start stays quiet.
    const quiet = bridge.notifications.filter((n) => n.key === 'facilities_stopped' || n.key === 'service_overloaded');
    expect(quiet).toEqual([]);
    bridge.setFunding('health', 0); // the clinic stops: a second unfunded facility doubles the cause
    session.step(BALANCE.time.daysPerMonth);
    const alerts = bridge.notifications.filter((n) => n.key === 'facilities_stopped');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: 'warning', params: { reason: 'unfunded', count: 2 } });
    expect(alerts[0]!.tile).toEqual({ x: expect.any(Number), y: expect.any(Number) });
    // A new city: a new baseline and an empty log.
    bridge.newCity({ name: 'Fresh', seed: 3, size: 32 });
    expect(bridge.notifications).toEqual([]);
    bridge.dispose();
  });
});
