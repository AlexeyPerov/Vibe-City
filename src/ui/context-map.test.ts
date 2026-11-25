import { describe, expect, it } from 'vitest';
import type { OverlayMode } from '../render/overlay-modes.ts';
import { ContextMapFollower, contextMapStep } from './context-map.ts';

describe('contextMapStep', () => {
  it('a tool opens its map when none is open, and leaving it closes the map it opened', () => {
    expect(contextMapStep('place-water_pump', 'none', null)).toEqual({ show: 'water', auto: 'water' });
    expect(contextMapStep('inspect', 'water', 'water')).toEqual({ show: 'none', auto: null });
    expect(contextMapStep('place-fire_station', 'none', null)).toEqual({ show: 'fire', auto: 'fire' });
    expect(contextMapStep('landfill', 'none', null)).toEqual({ show: 'waste', auto: 'waste' });
  });

  it('from one tool to the next the map follows; the same map stays as it is', () => {
    expect(contextMapStep('place-water_pump', 'power', 'power')).toEqual({ show: 'water', auto: 'water' });
    expect(contextMapStep('place-waste_to_energy', 'waste', 'waste')).toEqual({ show: null, auto: 'waste' });
    // A tool without a map of its own closes the previous tool's.
    expect(contextMapStep('bulldoze', 'police', 'police')).toEqual({ show: 'none', auto: null });
    // Zone tools show their zoning view, not a map.
    expect(contextMapStep('zone-r', 'access', 'access')).toEqual({ show: 'none', auto: null });
  });

  it('a map the player opened stays: no tool replaces or closes it', () => {
    expect(contextMapStep('place-water_pump', 'pollution', null)).toEqual({ show: null, auto: null });
    expect(contextMapStep('inspect', 'pollution', null)).toEqual({ show: null, auto: null });
    // The player switched maps while a tool's map was open: theirs now.
    expect(contextMapStep('inspect', 'desirability', 'power')).toEqual({ show: null, auto: null });
    // Already the tool's own map (a fix opened it with the tool): the tool may close it later.
    expect(contextMapStep('road', 'access', null)).toEqual({ show: null, auto: 'access' });
  });
});

describe('ContextMapFollower', () => {
  it('acts on tool changes only, not on the first tool or repeats', () => {
    const shown: OverlayMode[] = [];
    let current: OverlayMode = 'none';
    const show = (map: OverlayMode) => {
      shown.push(map);
      current = map;
    };
    const f = new ContextMapFollower();
    f.onTool('inspect', current, show);
    f.onTool('inspect', current, show);
    expect(shown).toEqual([]);
    f.onTool('place-coal_plant', current, show);
    f.onTool('place-coal_plant', current, show);
    f.onTool('place-water_pump', current, show);
    f.onTool('inspect', current, show);
    expect(shown).toEqual(['power', 'water', 'none']);
  });
});
