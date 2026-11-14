// Toolbar and palette icons of the build tools (P2-09). R, C and I show their zone letter instead;
// the density brush shows the icon of the density chosen in the picker (`DENSITY_ICONS`).

import type { ZoneDensity } from '../../core/types.ts';
import type { ToolId } from '../../game/tools/index.ts';
import type { IconName } from './icons.ts';

export const TOOL_ICONS: Partial<Record<ToolId, IconName>> = {
  inspect: 'inspect',
  road: 'road',
  bulldoze: 'bulldoze',
  dezone: 'dezone',
  'place-power': 'power',
  'place-water': 'water',
  'place-park': 'park',
  'place-plaza': 'plaza',
  'place-police': 'police',
  'place-fire': 'fire',
  'place-school': 'school',
  'place-hospital': 'hospital',
  landfill: 'landfill',
  'place-recycling': 'recycling',
  'place-incinerator': 'incinerator',
};

export const DENSITY_ICONS: Record<ZoneDensity, IconName> = { low: 'densityLow', medium: 'densityMedium', high: 'densityHigh' };
