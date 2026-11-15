// The compact HUD of narrow and short windows (UX review Medium 7). The HUD's geometry lives in CSS
// (Hud.svelte and the panels); these are the thresholds the components switch on and the numbers they
// come from, so the rules can be checked without a browser.

/** `--hud-edge` and `--hud-gap` of the theme (styles/theme.css). */
export const HUD_EDGE = 10;
export const HUD_GAP = 8;

/** Width of the Budget / Services side panel: `clamp(344px, 30vw, 420px)` (P2-D54). */
export function sidePanelWidth(viewportWidth: number): number {
  return Math.min(420, Math.max(344, viewportWidth * 0.3));
}

/**
 * The widest panel of the right column: City issues (360 px; the inspector is 316, toasts 320, the
 * log 340). It is what stands left of an open side panel on a wide window.
 */
export const COLUMN_WIDTH = 360;

/**
 * Whether the right column, standing left of an open side panel, keeps off the screen centre: on a
 * narrower window it stacks into the panel's own column instead (`stacksIntoDock`).
 */
export function columnBesidePanelFits(viewportWidth: number): boolean {
  const left = viewportWidth - HUD_EDGE - sidePanelWidth(viewportWidth) - HUD_GAP - COLUMN_WIDTH;
  return left > viewportWidth / 2;
}

/**
 * Below this width City issues, the log and the inspector do not stand left of an open side panel:
 * they take the top and the bottom of the panel's column, and the panel the height between them.
 */
export const DOCK_STACK_MIN_WIDTH = 1600;
export const DOCK_STACK_QUERY = `(max-width: ${DOCK_STACK_MIN_WIDTH - 0.02}px)`;

/** The share of the dock's height the column panels get while they share it with a side panel. */
export function dockShares(column: boolean, info: boolean): { column: number; info: number } {
  if (column && info) return { column: 0.3, info: 0.4 };
  return { column: column ? 0.4 : 0, info: info ? 0.5 : 0 };
}

/**
 * Short windows (1024×640): the maps panel folds into one Maps button with a popover of the twelve
 * maps, and the legend drops its hotkey line, so the left column fits under the top bar.
 */
export const COMPACT_HEIGHT = 720;
export const COMPACT_HEIGHT_QUERY = `(max-height: ${COMPACT_HEIGHT}px)`;

/** Up to this width the top bar's buttons show icons only (with tips and labels), so it keeps one row. */
export const TOP_BAR_ICONS_WIDTH = 1260;

/**
 * The inspector's detail sections (services, indicators, land, building) start open on a window at
 * least this tall, folded on a shorter one; the player's own choice is kept for the session.
 */
export const INSPECTOR_TALL = 900;

export function inspectorSectionsOpen(viewportHeight: number): boolean {
  return viewportHeight >= INSPECTOR_TALL;
}
