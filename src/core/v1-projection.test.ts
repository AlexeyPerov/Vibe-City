import { describe, expect, it } from 'vitest';
import { hashState } from './hash.ts';
import { createNewGame } from './state.ts';
import { v1Projection } from './v1-projection.ts';
import { addBuilding } from './world/buildings.ts';

describe('v1Projection (P2-00)', () => {
  it('drops exactly the proto-2 parts and leaves the state untouched', () => {
    const state = createNewGame({ seed: 9, size: 32 });
    addBuilding(state, { kind: 'R', x: 3, y: 3, w: 1, h: 1, level: 1, variant: 0, state: 'active', readyAt: 0, bornAt: 0, troubleMonths: 0 });
    const before = hashState(state);
    const view = v1Projection(state) as unknown as Record<string, Record<string, unknown>>;
    expect(Object.keys(view).sort()).toEqual(
      ['version', 'meta', 'tick', 'rng', 'world', 'buildings', 'buildingIndex', 'nextBuildingId', 'economy', 'growth', 'stats', 'flags', 'cooldowns'].sort(),
    );
    expect(Object.keys(view.economy!)).not.toContain('funding');
    expect(Object.keys(view.world!)).not.toContain('density');
    expect(Object.keys((view.buildings as unknown as object[])[0]!).sort()).toEqual(
      ['id', 'kind', 'x', 'y', 'w', 'h', 'level', 'variant', 'state', 'readyAt', 'bornAt', 'troubleMonths'].sort(),
    );
    expect(hashState(state)).toBe(before);
    expect(state.economy.funding.police).toBe(100);
    expect(state.buildings[0]!.health).toBe(50);
  });
});
