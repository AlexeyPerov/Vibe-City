import { expect, test, type Page } from '@playwright/test';
import type { DebugSnapshot, ViewInfo } from '../../src/game/debug-api.ts';
import type { ToolId, ToolPreview } from '../../src/game/tools/index.ts';
import { familyOf, type ToolFamily } from '../../src/game/tools/registry.ts';

// Shared e2e helpers (T17). Tests act like a player — the mouse on the canvas, clicks on the HUD — and
// use `window.__city` only to aim the mouse (tile → screen), to fast-forward time and to read state.
//
// Waiting is by condition, never by a fixed pause: headless Chromium draws WebGL in software
// (SwiftShader), and with several workers in parallel a frame can take far longer than on a GPU.

export interface Tile {
  x: number;
  y: number;
}

export type QueryParams = Record<string, string | number | boolean>;

/**
 * A new player's browser (`test.use({ storageState: NEW_PLAYER })`): nothing in localStorage, so a new
 * city shows the "First steps" checklist (P2-D49). Every other test runs in a returning player's browser
 * that closed it long ago (playwright.config.ts).
 */
export const NEW_PLAYER = { cookies: [], origins: [] };

/** The project runs against the static build (`npm run preview`): the debug API needs `?debug=1` there. */
export function isStaticBuild(): boolean {
  return test.info().project.metadata?.['build'] === 'static';
}

/**
 * Collects console errors, Svelte runtime warnings and uncaught exceptions of the page; call before
 * `goto`. WebGL performance warnings of SwiftShader ("GPU stall due to ReadPixels") are not ours.
 */
export function collectConsoleErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' || (msg.type() === 'warning' && /svelte/i.test(msg.text()))) {
      errors.push(`console ${msg.type()}: ${msg.text()}`);
    }
  });
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

/** Waits until the game runs: the debug API is installed and a frame with the map was drawn. */
export async function waitForGame(page: Page): Promise<void> {
  await page.waitForFunction(() => (window.__city?.perf().drawCalls ?? 0) > 0, undefined, { timeout: 30_000 });
}

/** Opens the game page with URL parameters (`?debug=1` is added on the static build) and waits for it. */
export async function gotoGame(page: Page, params: QueryParams | string = {}): Promise<void> {
  const query = new URLSearchParams(typeof params === 'string' ? params.replace(/^\?/, '') : stringify(params));
  if (isStaticBuild() && !query.has('debug')) query.set('debug', '1');
  const search = query.toString();
  await page.goto(search ? `/?${search}` : '/');
  await expect(page).toHaveTitle('Vibe City'); // not some other app on a reused port
  await waitForGame(page);
}

function stringify(params: QueryParams): Record<string, string> {
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)]));
}

export const snapshot = (page: Page): Promise<DebugSnapshot> => page.evaluate(() => window.__city!.getSnapshot());
export const view = (page: Page): Promise<ViewInfo> => page.evaluate(() => window.__city!.view());
export const hash = (page: Page): Promise<string> => page.evaluate(() => window.__city!.hash());
export const preview = (page: Page): Promise<ToolPreview | null> => page.evaluate(() => window.__city!.getPreview());
export const funds = async (page: Page): Promise<number> => (await snapshot(page)).funds;
export const tileInfo = (page: Page, t: Tile) => page.evaluate(([x, y]) => window.__city!.getTile(x!, y!)!, [t.x, t.y]);

/** Runs `ticks` days of simulation at once (`__city.step`) and returns the snapshot after them. */
export const advance = (page: Page, ticks: number): Promise<DebugSnapshot> =>
  page.evaluate((n) => window.__city!.step(n), ticks);

/** Waits until every changed map chunk has been rebuilt. */
export const settleChunks = (page: Page): Promise<void> =>
  expect.poll(() => page.evaluate(() => window.__city!.perf().chunksPending)).toBe(0);

/** Waits until the camera holds still for a few frames (wheel zoom is smoothed over several frames). */
export async function waitForCameraIdle(page: Page): Promise<void> {
  await page.evaluate(() => delete (window as { __e2eCamera?: unknown }).__e2eCamera);
  await page.waitForFunction(
    () => {
      const w = window as { __e2eCamera?: { key: string; frames: number } };
      const v = window.__city!.view();
      const key = `${v.zoom}|${v.target.x}|${v.target.y}`;
      if (w.__e2eCamera?.key === key) w.__e2eCamera.frames++;
      else w.__e2eCamera = { key, frames: 0 };
      return w.__e2eCamera.frames >= 3;
    },
    undefined,
    { polling: 'raf' },
  );
}

/**
 * Centre of a tile in page pixels. Fails when the point is off the canvas or a HUD panel covers it:
 * the mouse would hit the panel, not the map.
 */
export async function screenOf(page: Page, t: Tile): Promise<{ x: number; y: number }> {
  const hit = await page.evaluate(([x, y]) => {
    const p = window.__city!.tileToScreen(x!, y!);
    const el = document.elementFromPoint(p.x, p.y);
    const what = el ? `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}.${el.className}` : 'nothing';
    return { ...p, onCanvas: el?.id === 'game', what };
  }, [t.x, t.y]);
  expect(hit.onCanvas, `tile ${t.x},${t.y} at (${hit.x.toFixed(0)}, ${hit.y.toFixed(0)}) is under ${hit.what}`).toBe(true);
  return { x: hit.x, y: hit.y };
}

/** Moves the mouse over a tile and waits until the game's input sees the pointer there. */
export async function hoverTile(page: Page, t: Tile): Promise<void> {
  const p = await screenOf(page, t);
  await page.mouse.move(p.x, p.y);
  await expect.poll(async () => (await view(page)).pointer).toEqual({ x: t.x, y: t.y });
}

/** Left click on a tile, like a player (inspect, place a building, bulldoze one tile). */
export async function clickTile(page: Page, t: Tile): Promise<void> {
  await hoverTile(page, t);
  await page.mouse.down();
  await page.mouse.up();
}

/** Presses LMB on `from` and drags to `to`; the button stays down (`page.mouse.up()` applies the tool). */
export async function startDrag(page: Page, from: Tile, to: Tile, steps = 8): Promise<void> {
  await hoverTile(page, from);
  const b = await screenOf(page, to);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps });
}

/** A whole LMB drag from tile to tile: roads, zone rectangles, bulldozing an area. */
export async function dragTiles(page: Page, from: Tile, to: Tile, steps = 8): Promise<void> {
  await startDrag(page, from, to, steps);
  await page.mouse.up();
}

/**
 * Picks a tool with its toolbar button (not the API) and checks the button lights up; a tool of a family
 * (P3-13: every placement tool and landfill) with its family's button and then its palette tile.
 */
export async function selectTool(page: Page, id: ToolId): Promise<void> {
  const family = familyOf(id);
  if (family) return selectFamilyTool(page, family, id);
  const button = page.getByTestId(`tool-${id}`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect((await snapshot(page)).tool).toBe(id);
}

/**
 * Picks a tool of a family (P2-09, P3-13: police, fire, education, health, parks, power, water, waste) like a
 * player: the family's toolbar button, then the kind in the palette above the toolbar.
 */
export async function selectFamilyTool(page: Page, family: ToolFamily, id: ToolId): Promise<void> {
  const familyButton = page.getByTestId(`tool-family-${family}`);
  await familyButton.click();
  await expect(familyButton).toHaveAttribute('aria-pressed', 'true');
  const button = page.getByTestId(`tool-palette-${family}`).getByTestId(`tool-${id}`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect((await snapshot(page)).tool).toBe(id);
}

/**
 * Picks the zone density with its button above the toolbar (P2-09); the picker is there only while a
 * zone tool or the density brush is active.
 */
export async function selectZoneDensity(page: Page, density: 'low' | 'medium' | 'high'): Promise<void> {
  const button = page.getByTestId(`zone-density-${density}`);
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
}

/** A building's anchor (top-left) tile and id. */
export interface Placed extends Tile {
  id: number;
}

/** Anchors of every building of a kind, in reading order (the debug API reads them: aiming only). */
export async function buildingsOfKind(page: Page, kind: string): Promise<Placed[]> {
  return page.evaluate((k) => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    const out: { x: number; y: number; id: number }[] = [];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const b = c.getTile(x, y)!.buildingInfo;
        if (b?.kind === k && b.x === x && b.y === y) out.push({ x, y, id: b.id });
      }
    }
    return out;
  }, kind);
}

/** Puts the screen centre on a tile (aiming, P2-14): `__city.setCamera`, like a pan and zoom of the player. */
export async function aimAt(page: Page, t: Tile, zoom = 24): Promise<void> {
  await page.evaluate(([x, y, z]) => window.__city!.setCamera({ zoom: z!, x: x! + 0.5, y: y! + 0.5 }), [t.x, t.y, zoom]);
}

/**
 * Sets a department's funding with its slider in the Budget window (P2-10) and closes the window, like
 * a player; returns once the game has the new level.
 */
export async function setFundingInBudget(page: Page, department: string, level: number): Promise<void> {
  await page.getByTestId('open-budget').click();
  const panel = page.getByTestId('budget-panel');
  await expect(panel).toBeVisible();
  await page.getByTestId('budget-tab-funding').click();
  await expect(page.getByTestId('budget-tab-funding')).toHaveAttribute('aria-selected', 'true');
  await page.getByTestId(`funding-${department}`).fill(String(level));
  await expect(page.getByTestId(`funding-level-${department}`)).toHaveText(`${level}%`);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  expect((await snapshot(page)).funding[department as keyof DebugSnapshot['funding']]).toBe(level);
}

/** Notifications of the session with this key (state, not the toasts: those live 6 s of real time). */
export async function notificationsOf(page: Page, key: string): Promise<DebugSnapshot['notifications']> {
  return (await snapshot(page)).notifications.filter((n) => n.key === key);
}

/** `$1,234` (HUD and tooltip money) → 1234; `-$45` and `+$120` (changes of money) keep their sign. */
export function parseMoney(text: string | null): number {
  const match = /^([-+]?)\$([\d,]+)$/.exec((text ?? '').trim().replace('−', '-'));
  if (!match) throw new Error(`Not a money amount: ${JSON.stringify(text)}`);
  return (match[1] === '-' ? -1 : 1) * Number(match[2]!.replaceAll(',', ''));
}

/** Finds the highway (it runs along a whole row or column): `at(along, across)` hides which one. */
export async function highwayFrame(page: Page): Promise<(along: number, across: number) => Tile> {
  const found = await page.evaluate(() => {
    const c = window.__city!;
    const n = c.getSnapshot().mapSize;
    for (let i = 0; i < n; i++) {
      if (c.getTile(0, i)!.road === 2 && c.getTile(n - 1, i)!.road === 2) return { axis: 'row', at: i };
      if (c.getTile(i, 0)!.road === 2 && c.getTile(i, n - 1)!.road === 2) return { axis: 'col', at: i };
    }
    return null;
  });
  expect(found, 'the map has a highway').not.toBeNull();
  const { axis, at } = found!;
  return (along, across) => (axis === 'row' ? { x: along, y: at + across } : { x: at + across, y: along });
}

/**
 * Shows a map like a player: its button in the maps panel, or — on a short window, where the panel is
 * one Maps button (UX review Medium 7) — the Maps button, then the map in its popover.
 */
export async function pickMap(page: Page, kind: string): Promise<void> {
  const menu = page.getByTestId('overlay-menu');
  if (await menu.isVisible()) {
    await menu.click();
    await expect(page.getByTestId('overlay-popover')).toBeVisible();
  }
  await page.getByTestId(`overlay-${kind}`).click();
}

/**
 * How much of the window shows the map (UX review Medium 7): the share of the points of an 8 px grid
 * where the pointer reaches the canvas, not a HUD panel (what a click would hit), and whether the screen
 * centre does. Transient tips and toasts count as panels while they are there.
 */
export async function mapCoverage(page: Page): Promise<{ free: number; centre: boolean }> {
  return page.evaluate(() => {
    const step = 8;
    let free = 0;
    let all = 0;
    for (let y = step / 2; y < innerHeight; y += step) {
      for (let x = step / 2; x < innerWidth; x += step) {
        all++;
        if (document.elementFromPoint(x, y)?.id === 'game') free++;
      }
    }
    return { free: free / all, centre: document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.id === 'game' };
  });
}
