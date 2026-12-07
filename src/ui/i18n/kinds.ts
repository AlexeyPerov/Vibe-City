// English names of the placeable kinds (proto-3 catalog, GAME_DESIGN proto-3 §2): our own names (DECISIONS
// proto-3 P3-D05), one table that every other text table builds on — titles, phrases with an article,
// plurals. The SC4 prototype of a kind is named only in the balance comments, never here.

import { PLACEABLE_KINDS } from '../../core/config/civic.ts';
import type { PlaceableKind } from '../../core/types.ts';

interface KindName {
  /** Lower-case singular: "police station". */
  one: string;
  /** Lower-case plural: "police stations". */
  many: string;
  /** Indefinite article: "a" or "an". */
  article: 'a' | 'an';
  /** Its label in the family palette (P3-13), where the family says the rest: "Station" under Police. */
  short: string;
}

const NAMES: Readonly<Record<PlaceableKind, KindName>> = {
  police_post: { one: 'police post', many: 'police posts', article: 'a', short: 'Post' },
  police_station: { one: 'police station', many: 'police stations', article: 'a', short: 'Station' },
  police_headquarters: { one: 'police headquarters', many: 'police headquarters', article: 'a', short: 'Headquarters' },
  fire_station: { one: 'fire station', many: 'fire stations', article: 'a', short: 'Station' },
  fire_headquarters: { one: 'fire headquarters', many: 'fire headquarters', article: 'a', short: 'Headquarters' },
  primary_school: { one: 'primary school', many: 'primary schools', article: 'a', short: 'Primary' },
  secondary_school: { one: 'secondary school', many: 'secondary schools', article: 'a', short: 'Secondary' },
  clinic: { one: 'clinic', many: 'clinics', article: 'a', short: 'Clinic' },
  medical_center: { one: 'medical center', many: 'medical centers', article: 'a', short: 'Medical center' },
  lawn: { one: 'lawn', many: 'lawns', article: 'a', short: 'Lawn' },
  park: { one: 'small park', many: 'small parks', article: 'a', short: 'Small park' },
  playground: { one: 'playground', many: 'playgrounds', article: 'a', short: 'Playground' },
  square: { one: 'square', many: 'squares', article: 'a', short: 'Square' },
  green: { one: 'park green', many: 'park greens', article: 'a', short: 'Park green' },
  plaza: { one: 'plaza', many: 'plazas', article: 'a', short: 'Plaza' },
  large_park: { one: 'large park', many: 'large parks', article: 'a', short: 'Large park' },
  large_plaza: { one: 'large plaza', many: 'large plazas', article: 'a', short: 'Large plaza' },
  beach: { one: 'beach', many: 'beaches', article: 'a', short: 'Beach' },
  wind_turbine: { one: 'wind turbine', many: 'wind turbines', article: 'a', short: 'Wind' },
  gas_plant: { one: 'gas power plant', many: 'gas power plants', article: 'a', short: 'Gas' },
  coal_plant: { one: 'coal power plant', many: 'coal power plants', article: 'a', short: 'Coal' },
  oil_plant: { one: 'oil power plant', many: 'oil power plants', article: 'an', short: 'Oil' },
  water_tower: { one: 'water tower', many: 'water towers', article: 'a', short: 'Tower' },
  water_pump: { one: 'water pump', many: 'water pumps', article: 'a', short: 'Pump' },
  water_treatment: { one: 'water treatment plant', many: 'water treatment plants', article: 'a', short: 'Treatment' },
  recycling_center: { one: 'recycling center', many: 'recycling centers', article: 'a', short: 'Recycling' },
  waste_to_energy: { one: 'waste-to-energy plant', many: 'waste-to-energy plants', article: 'a', short: 'Waste-to-energy' },
};

/** "police station". */
export function kindName(kind: PlaceableKind): string {
  return NAMES[kind].one;
}

/** "Police station". */
export function kindTitle(kind: PlaceableKind): string {
  const one = NAMES[kind].one;
  return one.charAt(0).toUpperCase() + one.slice(1);
}

/** The palette label (P3-13): "Station" in the police palette, "Coal" in the power one. */
export function kindShort(kind: PlaceableKind): string {
  return NAMES[kind].short;
}

/** "a police station", "an oil power plant". */
export function kindWithArticle(kind: PlaceableKind): string {
  const n = NAMES[kind];
  return `${n.article} ${n.one}`;
}

/** ["police station", "police stations"]. */
export function kindPlural(kind: PlaceableKind): [string, string] {
  return [NAMES[kind].one, NAMES[kind].many];
}

/** A table over every placeable kind built from its name. */
export function byKind<T>(make: (kind: PlaceableKind) => T): Record<PlaceableKind, T> {
  return Object.fromEntries(PLACEABLE_KINDS.map((k) => [k, make(k)])) as Record<PlaceableKind, T>;
}

// The catalog and this table list the same kinds (a new kind needs a name here).
for (const kind of PLACEABLE_KINDS) if (!NAMES[kind]) throw new Error(`kinds.ts: ${kind} has no name`);
