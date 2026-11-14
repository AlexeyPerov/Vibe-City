import { describe, expect, it } from 'vitest';
import { FIRST_STEP_IDS, type FirstStepsProgress } from '../game/first-steps.ts';
import { TOOL_DEFS } from '../game/tools/index.ts';
import {
  expireFirstSteps,
  FIRST_STEP_ACTIONS,
  firstStepsShown,
  initialFirstSteps,
  reopenFirstSteps,
  seeFirstSteps,
  skipFirstSteps,
  type FirstStepsPanel,
} from './first-steps.ts';
import {
  FIRST_STEPS_DONE,
  FIRST_STEPS_STORAGE_KEY,
  loadFirstStepsFinished,
  saveFirstStepsFinished,
  type FirstStepsStorage,
} from './first-steps-memory.ts';

const NONE = Object.fromEntries(FIRST_STEP_IDS.map((id) => [id, false])) as FirstStepsProgress;
const ALL = Object.fromEntries(FIRST_STEP_IDS.map((id) => [id, true])) as FirstStepsProgress;
/** A grown city, paused: every city step, not the clock. */
const GROWN: FirstStepsProgress = { ...ALL, clock: false };

/** Feeds snapshots (city key, progress) in order. */
function see(panel: FirstStepsPanel, ...looks: [number, FirstStepsProgress][]): FirstStepsPanel {
  return looks.reduce((p, [city, progress]) => seeFirstSteps(p, city, progress), panel);
}

describe('first steps panel (P2-D49)', () => {
  it('shows for a new city and ticks steps off in any order; the last one done says "all set" and finishes', () => {
    let p = see(initialFirstSteps(false), [0, NONE]);
    expect(p.phase).toBe('list');
    p = see(p, [0, { ...NONE, power: true }], [0, { ...NONE, power: true, clock: true }], [0, { ...ALL, homes: false }]);
    expect(p).toMatchObject({ phase: 'list', finished: false });
    p = see(p, [0, ALL]);
    expect(p).toMatchObject({ phase: 'done', finished: true });
    expect(firstStepsShown(p)).toBe(true);
    // Further snapshots change nothing; the timer takes it away.
    expect(see(p, [0, ALL])).toBe(p);
    p = expireFirstSteps(p);
    expect(p.phase).toBe('hidden');
    // Once finished it stays away: the next city does not show it.
    expect(see(p, [1, NONE]).phase).toBe('hidden');
  });

  it('a step undone opens again (the clock paused) and the list waits for it', () => {
    let p = see(initialFirstSteps(false), [0, { ...NONE, clock: true }], [0, { ...ALL, power: false }]);
    // Power built while the clock was paused again: everything but the clock.
    p = see(p, [0, GROWN]);
    expect(p).toMatchObject({ phase: 'list', finished: false, allDone: false });
    p = see(p, [0, ALL]);
    expect(p.phase).toBe('done');
  });

  it('a grown city is left alone; a new city after it shows the list', () => {
    let p = see(initialFirstSteps(false), [0, GROWN]);
    expect(p).toMatchObject({ phase: 'hidden', grown: true, finished: false });
    // Running it (all done) does not count as finishing: nothing was shown.
    p = see(p, [0, ALL]);
    expect(p).toMatchObject({ phase: 'hidden', finished: false });
    p = see(p, [1, NONE]);
    expect(p).toMatchObject({ phase: 'list', grown: false });
    // A partly built save is not grown: the list shows with its steps done.
    expect(see(initialFirstSteps(false), [0, { ...NONE, road: true, homes: true }]).phase).toBe('list');
  });

  it('a city all done at the page start, running, is grown too (no "all set" flash)', () => {
    expect(see(initialFirstSteps(false), [0, ALL])).toMatchObject({ phase: 'hidden', finished: false });
  });

  it('"Skip tutorial" finishes it at once, whatever is done; a browser that finished it never shows it by itself', () => {
    let p = see(initialFirstSteps(false), [0, NONE]);
    p = skipFirstSteps(p);
    expect(p).toMatchObject({ phase: 'hidden', finished: true });
    expect(see(p, [0, ALL], [1, NONE], [2, NONE]).phase).toBe('hidden');
    expect(see(initialFirstSteps(true), [0, NONE]).phase).toBe('hidden');
    // Midway (two steps done, the clock running) and on "all set" before its timer: the same.
    const midway = see(initialFirstSteps(false), [0, NONE], [0, { ...NONE, road: true, homes: true, clock: true }]);
    expect(skipFirstSteps(midway)).toMatchObject({ phase: 'hidden', finished: true });
    const allSet = see(initialFirstSteps(false), [0, NONE], [0, ALL]);
    expect(allSet.phase).toBe('done');
    expect(skipFirstSteps(allSet)).toMatchObject({ phase: 'hidden', finished: true });
    // Skipped, then brought back from Controls: on screen again, not finished until the next skip.
    const back = reopenFirstSteps(skipFirstSteps(midway));
    expect(back).toMatchObject({ phase: 'list', finished: false });
    expect(see(back, [0, { ...NONE, road: true, homes: true, clock: true }])).toBe(back);
  });

  it('the Controls window brings it back for the city on screen, even a grown one, until closed', () => {
    let p = see(initialFirstSteps(true), [0, NONE]);
    p = reopenFirstSteps(p);
    expect(p).toMatchObject({ phase: 'list', finished: false });
    expect(see(p, [0, ALL]).phase).toBe('done');
    // Grown and running: "all set" stays (no change to all done while shown), the close button finishes it.
    let g = reopenFirstSteps(see(initialFirstSteps(false), [0, ALL]));
    g = see(g, [0, ALL], [0, ALL]);
    expect(g).toMatchObject({ phase: 'list', allDone: true, finished: false });
    expect(expireFirstSteps(g)).toBe(g);
    expect(skipFirstSteps(g)).toMatchObject({ phase: 'hidden', finished: true });
  });

  it('"all set" gives way to a new city like the list does', () => {
    let p = see(initialFirstSteps(false), [0, NONE], [0, ALL]);
    expect(p.phase).toBe('done');
    p = see(p, [1, NONE]);
    expect(p.phase).toBe('hidden');
  });

  it('every open step offers a real tool or the clock', () => {
    const tools = new Set(TOOL_DEFS.map((d) => d.tool.id));
    for (const id of FIRST_STEP_IDS) {
      expect(FIRST_STEP_ACTIONS[id].length, id).toBeGreaterThan(0);
      for (const a of FIRST_STEP_ACTIONS[id]) if (a.kind === 'tool') expect(tools.has(a.tool), `${id}: ${a.tool}`).toBe(true);
    }
    expect(FIRST_STEP_ACTIONS.clock).toEqual([{ kind: 'play' }]);
  });
});

/** A Map-backed storage; `broken` throws on every call (blocked storage). */
function memoryStorage(broken = false): FirstStepsStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  const guard = () => {
    if (broken) throw new Error('blocked');
  };
  return {
    data,
    getItem: (k) => (guard(), data.get(k) ?? null),
    setItem: (k, v) => (guard(), void data.set(k, v)),
    removeItem: (k) => (guard(), void data.delete(k)),
  };
}

describe('first steps memory', () => {
  it('remembers "finished" under its key and forgets it again', () => {
    const storage = memoryStorage();
    expect(loadFirstStepsFinished(storage)).toBe(false);
    saveFirstStepsFinished(storage, true);
    expect(storage.data.get(FIRST_STEPS_STORAGE_KEY)).toBe(FIRST_STEPS_DONE);
    expect(loadFirstStepsFinished(storage)).toBe(true);
    saveFirstStepsFinished(storage, false);
    expect(storage.data.has(FIRST_STEPS_STORAGE_KEY)).toBe(false);
    expect(loadFirstStepsFinished(storage)).toBe(false);
    storage.data.set(FIRST_STEPS_STORAGE_KEY, 'something else');
    expect(loadFirstStepsFinished(storage)).toBe(false);
  });

  it('no or a blocked storage: never throws, the panel counts as not finished', () => {
    expect(loadFirstStepsFinished(null)).toBe(false);
    expect(() => saveFirstStepsFinished(null, true)).not.toThrow();
    const broken = memoryStorage(true);
    expect(loadFirstStepsFinished(broken)).toBe(false);
    expect(() => saveFirstStepsFinished(broken, true)).not.toThrow();
    expect(() => saveFirstStepsFinished(broken, false)).not.toThrow();
  });
});
