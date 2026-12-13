// Texts of the "First steps" checklist of a new city (DECISIONS P2-D49). Numbers come from BALANCE.

import { BALANCE } from '../../core/config/balance.ts';
import { DEFAULT_POWER_KIND, DEFAULT_WATER_KIND } from '../../core/config/civic.ts';
import { placeToolOf } from '../../game/tools/types.ts';
import type { FirstStepId } from '../../game/first-steps.ts';
import { formatCount } from '../format.ts';

const { accessRadius } = BALANCE.roads;
const maxStage = { low: BALANCE.stages.bands.R.low[1] };
const penaltyRamp = BALANCE.desirability.shortageRamp;

export const firstStepsTexts = {
  title: 'First steps',
  progress: (done: number, total: number): string => `${done} of ${total}`,
  /** The header's button while steps are open: always there, one click, no confirmation. */
  skip: 'Skip tutorial',
  skipHint: 'Hide the first steps for good in this browser; Show first steps in the Controls window (?) brings them back',
  /** The same button on "all set". */
  close: 'Close',
  closeHint: 'Close the first steps; Show first steps in the Controls window (?) brings them back',
  /** What to do, short (the list). */
  steps: {
    road: 'Build a road off the highway',
    homes: 'Zone homes',
    jobs: 'Zone jobs',
    // P4-01: a plant and a line to the zones; short, so the row keeps one line beside its two buttons.
    power: 'Power your zones',
    water: 'Water your zones',
    clock: 'Start the clock',
  } satisfies Record<FirstStepId, string>,
  /** Why, one line: under the next step, and the tooltip of the others. */
  why: {
    road: 'Drag a road from the highway, the city’s link to the world. Only roads connected to it count.',
    homes: `Residential (R) zones within ${accessRadius} tiles of a connected road bring residents.`,
    jobs: 'Residents need work: commercial (C) or industrial (I) zones near a connected road.',
    power: `Power reaches ${BALANCE.networks.powerLine.reach} tiles from a plant, a power line, a building or a zone: draw a line from the plant to your zones. Roads carry none. Without power nothing is built at all.`,
    water: `Pipes water ${BALANCE.networks.pipe.reach} tiles around them; nothing else carries water. A pump needs a road and power. Without water buildings stop at stage 1.`,
    clock: 'Builders come only while time runs: Space, or 1x–3x in the top bar.',
  } satisfies Record<FirstStepId, string>,
  doneHint: 'Done',
  todoHint: 'To do',
  /** Button labels of the open steps' actions. */
  actions: {
    road: 'Road',
    'zone-r': 'R',
    'zone-c': 'C',
    'zone-i': 'I',
    // Short: each open step's row keeps one line beside its buttons (P4-02: two each for power and water).
    [placeToolOf(DEFAULT_POWER_KIND)]: 'Plant',
    'power-line': 'Line',
    pipe: 'Pipes',
    [placeToolOf(DEFAULT_WATER_KIND)]: 'Pump',
    play: 'Play',
  } as Record<string, string>,
  playHint: 'Start the clock at normal speed (1x)',
  allSet: 'All set: your city is on its way!',
  /** What a new player learns only later otherwise (the "all set" panel). */
  tips: [
    `Low density stops at stage ${maxStage.low}: zone medium or high (above the toolbar while zoning) to grow taller.`,
    `Services start to count from ${formatCount(penaltyRamp.from)} residents. City issues (the warning button in the top bar) shows what holds the city back.`,
  ],
  /** The Controls window's way back to the checklist. */
  reopen: 'Show first steps',
  reopenTitle: 'New here?',
  reopenHint: 'The checklist of a new city: a road, homes and jobs, power and water, then the clock.',
} as const;
