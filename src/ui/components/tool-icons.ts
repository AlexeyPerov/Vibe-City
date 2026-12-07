// Toolbar and palette icons of the build tools (P2-09, P3-13). R, C and I show their zone letter instead;
// the density brush shows the icon of the density chosen in the picker (`DENSITY_ICONS`). A placement
// tool shows its kind's icon: the power plants and water buildings their own, the other kinds their
// family's (the palette names the kind under it).

import { PLACEABLE_KINDS } from '../../core/config/civic.ts';
import type { PlaceableKind, ZoneDensity } from '../../core/types.ts';
import { placeToolOf, type ToolId } from '../../game/tools/index.ts';
import type { IconName } from './icons.ts';

const KIND_ICONS: Record<PlaceableKind, IconName> = {
  police_post: 'police',
  police_station: 'police',
  police_headquarters: 'police',
  fire_station: 'fire',
  fire_headquarters: 'fire',
  primary_school: 'school',
  secondary_school: 'school',
  clinic: 'hospital',
  medical_center: 'hospital',
  lawn: 'park',
  park: 'park',
  playground: 'park',
  square: 'plaza',
  green: 'park',
  plaza: 'plaza',
  large_park: 'park',
  large_plaza: 'plaza',
  beach: 'park',
  wind_turbine: 'windTurbine',
  gas_plant: 'gasPlant',
  coal_plant: 'coalPlant',
  oil_plant: 'oilPlant',
  water_tower: 'waterTower',
  water_pump: 'waterPump',
  // Its own icon comes with the palette entry (P4-04, P4-07); the family's until then.
  water_treatment: 'water',
  recycling_center: 'recycling',
  waste_to_energy: 'incinerator',
};

export const TOOL_ICONS: Partial<Record<ToolId, IconName>> = {
  inspect: 'inspect',
  road: 'road',
  bulldoze: 'bulldoze',
  dezone: 'dezone',
  landfill: 'landfill',
  'power-line': 'powerLine',
  pipe: 'pipe',
  ...Object.fromEntries(PLACEABLE_KINDS.map((k) => [placeToolOf(k), KIND_ICONS[k]])),
};

export const DENSITY_ICONS: Record<ZoneDensity, IconName> = { low: 'densityLow', medium: 'densityMedium', high: 'densityHigh' };
