import { describe, expect, it } from 'vitest';
import {
  COLUMN_WIDTH,
  COMPACT_HEIGHT,
  DOCK_STACK_MIN_WIDTH,
  DOCK_STACK_QUERY,
  columnBesidePanelFits,
  dockShares,
  infoBesideToolbarFits,
  INFO_BESIDE_TOOLBAR_MIN_WIDTH,
  inspectorSectionsOpen,
  sidePanelWidth,
  TOP_BAR_ICONS_WIDTH,
} from './hud-layout.ts';

describe('compact HUD rules (UX review Medium 7)', () => {
  it('P3-13: the info panel stands beside the wider toolbar only where it fits', () => {
    for (let w = INFO_BESIDE_TOOLBAR_MIN_WIDTH; w < 2560; w++) expect(infoBesideToolbarFits(w), `${w} px`).toBe(true);
    for (const w of [1024, 1280]) expect(infoBesideToolbarFits(w), `${w} px`).toBe(false);
  });

  it('the side panel is as wide as the CSS clamp says', () => {
    expect(sidePanelWidth(1024)).toBe(344);
    expect(sidePanelWidth(1280)).toBe(384);
    expect(sidePanelWidth(1366)).toBeCloseTo(409.8);
    expect(sidePanelWidth(1920)).toBe(420);
  });

  it('the column stacks into the side panel wherever, beside it, it would reach the screen centre', () => {
    for (let w = 1024; w < 2560; w++) {
      const stacked = w < DOCK_STACK_MIN_WIDTH;
      if (!stacked) expect(columnBesidePanelFits(w), `${w} px`).toBe(true);
      if (!columnBesidePanelFits(w)) expect(stacked, `${w} px`).toBe(true);
    }
    // The supported sizes of the review all stack; a full-HD window keeps the column beside the panel.
    for (const w of [1024, 1280, 1366, 1440, 1536]) expect(columnBesidePanelFits(w), `${w} px`).toBe(false);
    expect(columnBesidePanelFits(1920)).toBe(true);
    expect(COLUMN_WIDTH).toBe(360); // City issues, the widest of the column
    expect(DOCK_STACK_QUERY).toBe('(max-width: 1599.98px)');
  });

  it('a stacked column leaves the side panel at least 30% of its height', () => {
    expect(dockShares(false, false)).toEqual({ column: 0, info: 0 });
    expect(dockShares(true, false)).toEqual({ column: 0.4, info: 0 });
    expect(dockShares(false, true)).toEqual({ column: 0, info: 0.5 });
    expect(dockShares(true, true)).toEqual({ column: 0.3, info: 0.4 });
    for (const [c, i] of [[true, false], [false, true], [true, true]] as const) {
      const s = dockShares(c, i);
      expect(1 - s.column - s.info).toBeGreaterThanOrEqual(0.3 - 1e-9);
    }
  });

  it('which windows get the compact parts', () => {
    // The maps panel folds into a button on a short window only: 1024×640, not 1280×800 or 1366×768.
    expect(640 <= COMPACT_HEIGHT).toBe(true);
    expect(768 <= COMPACT_HEIGHT).toBe(false);
    // The top bar's buttons drop their words below a labelled single row's width.
    expect(1024 <= TOP_BAR_ICONS_WIDTH).toBe(true);
    expect(1280 <= TOP_BAR_ICONS_WIDTH).toBe(false);
    // The inspector's details start folded on 640–800 px tall windows, open on a full-HD one.
    for (const h of [640, 720, 768, 800, 899]) expect(inspectorSectionsOpen(h), `${h} px`).toBe(false);
    for (const h of [900, 1080, 1440]) expect(inspectorSectionsOpen(h), `${h} px`).toBe(true);
  });
});
