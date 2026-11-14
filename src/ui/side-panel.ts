// The Budget and Services panels (P2-D54): docked at the right edge under the top bar instead of modal
// dialogs, so the city stays visible and alive around them. Pure rules of the dock: which panel a top
// bar button leaves open, when the panel takes Esc, where the focus goes back as it closes.

export type SidePanelId = 'budget' | 'services';

/**
 * What takes Esc before the right column's panels (City issues, the notification log): a modal dialog
 * (New City, Save / Load, Controls), the side panel or the demand panel by the bars. The column panel
 * closes on the next Esc.
 */
export const ESC_FIRST_SELECTOR = 'dialog[open], [data-side-panel], [data-demand-panel]';

/** A top bar button: opens its panel (in place of the other one), or closes it when it is open already. */
export function togglePanel(open: SidePanelId | null, which: SidePanelId): SidePanelId | null {
  return open === which ? null : which;
}

/** Where a key event comes from, for the side panel's listener on the window. */
export interface KeyContext {
  key: string;
  /** A modal dialog is open over the panel: it takes the keys. */
  modal: boolean;
  /** The key was pressed inside the panel (its own controls get it; the game does not). */
  inside: boolean;
  /** The key went into a form field (outside the panel: the city name, whose Esc cancels the rename). */
  typing: boolean;
  /** The focus is nowhere — on the page body: its element was removed or disabled, or the player clicked an empty spot. */
  stray: boolean;
  /** The panel had the keys last: it took the focus or was clicked since the player last clicked elsewhere. */
  owns: boolean;
}

/**
 * What the panel does with a key before anything else sees it: `close` on Esc from anywhere — the map,
 * the HUD, inside it — except under a modal dialog or in a field outside it; `keep` a key whose focus fell
 * out of the panel onto the page (the game must not get it, the panel takes the focus back); else `pass`
 * (the map's keys after a click on it are the game's; keys inside go on to the panel's own controls).
 */
export function panelKeyRoute(c: KeyContext): 'close' | 'keep' | 'pass' {
  if (c.modal) return 'pass';
  if (c.key === 'Escape' && (c.inside || !c.typing)) return 'close';
  return c.stray && c.owns ? 'keep' : 'pass';
}

interface Focusable {
  readonly isConnected: boolean;
}

/**
 * Where the focus goes as the panel closes: back to what had it before the panel opened (a top bar
 * button reached with the keyboard), when the focus is in the panel or lost to the page body — not when
 * the player has put it somewhere else since. `null`: leave the focus where it is.
 */
export function focusBack<T extends Focusable>(
  opener: T | null,
  active: T | null,
  body: T | null,
  inPanel: (el: T) => boolean,
): T | null {
  if (opener === null || opener === body || !opener.isConnected || inPanel(opener)) return null;
  return active === null || active === body || inPanel(active) ? opener : null;
}
