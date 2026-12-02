// HUD icons (D-22: no icon library). Existing controls use 24×24 currentColor paths;
// proto-2 uses the approved v4 colour SVG assets, proto-3 (P3-13) six more drawn in their palette. Rendered by Icon.svelte.

import police from '../assets/icons/proto-2/police.svg';
import fire from '../assets/icons/proto-2/fire.svg';
import school from '../assets/icons/proto-2/school.svg';
import hospital from '../assets/icons/proto-2/hospital.svg';
import park from '../assets/icons/proto-2/park.svg';
import plaza from '../assets/icons/proto-2/plaza.svg';
import waste from '../assets/icons/proto-2/waste.svg';
import landfill from '../assets/icons/proto-2/landfill.svg';
import recycling from '../assets/icons/proto-2/recycling.svg';
import incinerator from '../assets/icons/proto-2/incinerator.svg';
import densityLow from '../assets/icons/proto-2/densityLow.svg';
import densityMedium from '../assets/icons/proto-2/densityMedium.svg';
import densityHigh from '../assets/icons/proto-2/densityHigh.svg';
import windTurbine from '../assets/icons/proto-3/windTurbine.svg';
import gasPlant from '../assets/icons/proto-3/gasPlant.svg';
import coalPlant from '../assets/icons/proto-3/coalPlant.svg';
import oilPlant from '../assets/icons/proto-3/oilPlant.svg';
import waterTower from '../assets/icons/proto-3/waterTower.svg';
import waterPump from '../assets/icons/proto-3/waterPump.svg';

export interface IconDef {
  /** A bundled, self-coloured SVG on the same 24×24 grid. */
  src?: string;
  stroke?: readonly string[];
  fill?: readonly string[];
}

export const ICONS = {
  inspect: { stroke: ['M10.5 4.5a6 6 0 1 0 0 12a6 6 0 1 0 0-12z', 'M15 15l5.5 5.5'] },
  /** P2-D52: the Undo button — an arrow turning back. */
  undo: { stroke: ['M9 14L4 9l5-5', 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11'] },
  road: { stroke: ['M7.5 21L10 3', 'M16.5 21L14 3', 'M12 5.5v2.5', 'M12 11v2.5', 'M12 16.5V19'] },
  // P4-01: a lattice pylon with two cross-arms (the full art comes with P4-06, P4-07).
  powerLine: { stroke: ['M8 21L11 4h2l3 17', 'M5 7h14', 'M6.5 11h11', 'M9.5 14.5l5 3', 'M14.5 14.5l-5 3'] },
  // P4-02: a pipe with a joint and a drop (the water pipe tool and the Underground view).
  pipe: { stroke: ['M3 9h7v4h7', 'M3 13h3v4', 'M10 7v8', 'M17 11v4', 'M19 16.5c0 1.4-1 2.5-2 2.5s-2-1.1-2-2.5 2-4 2-4 2 2.6 2 4z'] },
  bulldoze: { stroke: ['M4 7h16', 'M9 7V4h6v3', 'M6 7l1 13h10l1-13', 'M10 11v5.5', 'M14 11v5.5'] },
  dezone: {
    stroke: [
      'M4 9V5a1 1 0 0 1 1-1h4',
      'M15 4h4a1 1 0 0 1 1 1v4',
      'M20 15v4a1 1 0 0 1-1 1h-4',
      'M9 20H5a1 1 0 0 1-1-1v-4',
      'M9.5 9.5l5 5',
      'M14.5 9.5l-5 5',
    ],
  },
  power: { fill: ['M13.5 2L4.5 13.5h6.5L9.5 22l10-12.5h-6.5z'] },
  water: { fill: ['M12 2.5c-3.8 4.8-6.5 8.4-6.5 11.7a6.5 6.5 0 0 0 13 0c0-3.3-2.7-6.9-6.5-11.7z'] },
  /** A drop with a smudge of dirt in it: the water pollution map (P4-04). */
  waterPollution: {
    stroke: ['M12 2.5c-3.8 4.8-6.5 8.4-6.5 11.7a6.5 6.5 0 0 0 13 0c0-3.3-2.7-6.9-6.5-11.7z', 'M8.5 14.5c1.2-1 2.3 1 3.5 0s2.3 1 3.5 0', 'M9.5 17.5c.8-.7 1.7.7 2.5 0s1.7.7 2.5 0'],
  },
  pause: { fill: ['M6.5 5h3.5v14H6.5z', 'M14 5h3.5v14H14z'] },
  play: { fill: ['M7 4.5l12.5 7.5L7 19.5z'] },
  /** UX review Medium 7: the Maps button of a short window — stacked map sheets. */
  maps: { stroke: ['M12 3.5l9 4.5-9 4.5-9-4.5z', 'M3 12.5l9 4.5 9-4.5', 'M3 16.5l9 4.5 9-4.5'] },
  budget: { stroke: ['M3 20.5h18', 'M6 20.5v-7', 'M11 20.5V8', 'M16 20.5v-10', 'M20.5 4.5l-5 4-4-2.5-6.5 4.5'] },
  // City services window (P2-10): a public building with columns.
  services: { stroke: ['M3.5 9L12 4l8.5 5z', 'M6 11.5v6', 'M10 11.5v6', 'M14 11.5v6', 'M18 11.5v6', 'M3.5 20.5h17'] },
  newCity: { stroke: ['M12 5v14', 'M5 12h14'] },
  save: { stroke: ['M5 3.5h11l3.5 3.5v13.5H5z', 'M8.5 3.5v5h7v-5', 'M8.5 20.5V15h7v5.5'] },
  bell: { stroke: ['M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15z', 'M10 20.5a2 2 0 0 0 4 0'] },
  people: {
    stroke: [
      'M9 11a3.2 3.2 0 1 0 0-6.4a3.2 3.2 0 1 0 0 6.4z',
      'M3 20c0-3.4 2.7-6 6-6s6 2.6 6 6',
      'M15.5 4.8a3.2 3.2 0 0 1 0 6',
      'M17.5 14.3c2 .8 3.5 2.9 3.5 5.7',
    ],
  },
  calendar: { stroke: ['M4 6h16v14.5H4z', 'M4 10.5h16', 'M8.5 3.5v4', 'M15.5 3.5v4'] },
  close: { stroke: ['M6.5 6.5l11 11', 'M17.5 6.5l-11 11'] },
  dice: {
    stroke: ['M5.5 4h13a1.5 1.5 0 0 1 1.5 1.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4z'],
    fill: [
      'M8.5 7a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3z',
      'M15.5 14a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3z',
      'M12 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 1 0 0-3z',
    ],
  },
  pencil: { stroke: ['M4 20h4L19.5 8.5l-4-4L4 16z', 'M13.5 6.5l4 4'] },
  info: { stroke: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 11v6', 'M12 7.5v.01'] },
  hint: {
    stroke: [
      'M9 17.5h6',
      'M10 21h4',
      'M12 3a6 6 0 0 0-3.8 10.6c.6.6.8 1.3.8 2.1V17.5h6v-1.8c0-.8.2-1.5.8-2.1A6 6 0 0 0 12 3z',
    ],
  },
  warning: { stroke: ['M12 3.5L2.5 20h19z', 'M12 10v4.5', 'M12 17.2v.01'] },
  critical: { stroke: ['M8 3h8l5 5v8l-5 5H8l-5-5V8z', 'M12 7.5v6', 'M12 16.5v.01'] },
  target: { stroke: ['M12 5a7 7 0 1 0 0 14a7 7 0 1 0 0-14z', 'M12 2v4', 'M12 18v4', 'M2 12h4', 'M18 12h4'] },
  /** A done step of the first steps checklist (P2-D49). */
  check: { stroke: ['M5 12.5l4.5 4.5L19 7.5'] },
  // Save / Load dialog (T14).
  download: { stroke: ['M12 3.5v11', 'M7.5 10l4.5 4.5 4.5-4.5', 'M4.5 16.5v3.5h15v-3.5'] },
  upload: { stroke: ['M12 15V4', 'M7.5 8.5L12 4l4.5 4.5', 'M4.5 16.5v3.5h15v-3.5'] },
  folder: { stroke: ['M3.5 6.5h6l2 2.5h9v10.5h-17z'] },
  browser: { stroke: ['M3.5 5h17v14h-17z', 'M3.5 9h17', 'M6.5 7h.01', 'M9 7h.01'] },
  trash: { stroke: ['M5 7h14', 'M9.5 7V4.5h5V7', 'M6.5 7l1 13h9l1-13'] },
  clock: { stroke: ['M12 3.5a8.5 8.5 0 1 0 0 17a8.5 8.5 0 1 0 0-17z', 'M12 7.5V12l3 2'] },
  // Overlays (T15).
  smoke: { stroke: ['M7 19h9.5a3.5 3.5 0 0 0 .4-7a5.2 5.2 0 0 0-10-1.3A3.9 3.9 0 0 0 7 19z', 'M9 6.5c0-1.5 1.5-1.5 1.5-3'] },
  heart: { stroke: ['M12 19.5s-7-4.4-7-10a3.9 3.9 0 0 1 7-2.4a3.9 3.9 0 0 1 7 2.4c0 5.6-7 10-7 10z'] },
  // Proto-2: the approved Recraft v4 set is the default for these names.
  police: { src: police },
  fire: { src: fire },
  school: { src: school },
  hospital: { src: hospital },
  park: { src: park },
  plaza: { src: plaza },
  waste: { src: waste },
  landfill: { src: landfill },
  recycling: { src: recycling },
  incinerator: { src: incinerator },
  densityLow: { src: densityLow },
  densityMedium: { src: densityMedium },
  densityHigh: { src: densityHigh },
  // Proto-3 palettes (P3-13): the power plants and water buildings, drawn in the proto-2 set's palette.
  windTurbine: { src: windTurbine },
  gasPlant: { src: gasPlant },
  coalPlant: { src: coalPlant },
  oilPlant: { src: oilPlant },
  waterTower: { src: waterTower },
  waterPump: { src: waterPump },
  // Graphics settings (T18).
  sliders: {
    stroke: ['M4 7h9', 'M17 7h3', 'M15 5a2 2 0 1 0 0 4a2 2 0 1 0 0-4z', 'M4 17h3', 'M11 17h9', 'M9 15a2 2 0 1 0 0 4a2 2 0 1 0 0-4z'],
  },
} as const satisfies Record<string, IconDef>;

export type IconName = keyof typeof ICONS;
