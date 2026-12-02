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

/** The toolbar's width with the eight family buttons of P3-13 (measured: 698 px), rounded up. */
export const TOOLBAR_WIDTH = 700;
/** The info panel's width (`--info-w`, InfoPanel.svelte). */
export const INFO_WIDTH = 316;

/** Whether the info panel at the bottom-right corner keeps clear of the centred toolbar. */
export function infoBesideToolbarFits(viewportWidth: number): boolean {
  return viewportWidth / 2 + TOOLBAR_WIDTH / 2 + HUD_GAP <= viewportWidth - HUD_EDGE - INFO_WIDTH;
}

/**
 * Below this width the info panel stands above the toolbar's row instead of beside it (Hud.svelte's media
 * query `max-width: 1399.98px`); 1 366 px would just fit, the margin is for the font and the scrollbar.
 */
export const INFO_BESIDE_TOOLBAR_MIN_WIDTH = 1400;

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
 * Short windows (1024×640): the maps panel folds into one Maps button with a popover of the thirteen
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
