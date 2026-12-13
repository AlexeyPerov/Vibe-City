// Player intents. Every world change goes through a Command: validate → apply at a tick boundary.

import type {
  BuildingKind,
  BuildingStage,
  BuildingState,
  CivicKind,
  Department,
  Developer,
  Facing,
  OrdinanceId,
  PlaceableKind,
  TileCoord,
  TileIndex,
  TileRect,
  ZoneDensity,
  ZoneKey,
} from '../types.ts';

export type Command =
  /** L-shaped path from the road tool. */
  | { type: 'buildRoad'; path: TileCoord[] }
  /** P4-01: a power line along a path of 4-adjacent tiles (the tool makes it L-shaped). */
  | { type: 'buildPowerLine'; path: TileCoord[] }
  /** P4-02: water pipes under a path of 4-adjacent tiles (the tool makes it L-shaped). */
  | { type: 'buildPipe'; path: TileCoord[] }
  /** P4-02: takes the pipes (whole or broken) out of a rectangle: the bulldozer of the Underground view. */
  | { type: 'removePipes'; rect: TileRect }
  /**
   * Empty land becomes R/C/I at `density` (default `low`; GAME_DESIGN proto-2 §1): one operation with
   * the zone, priced by the target density per changed tile. Without `density` tiles already in the
   * zone keep theirs; a building's density changes with `setZoneDensity`.
   */
  | { type: 'zone'; rect: TileRect; zone: ZoneKey; density?: ZoneDensity }
  /** Removes R/C/I or landfill from tiles without a building; a landfill holding waste is refused (P2-05). */
  | { type: 'dezone'; rect: TileRect }
  /** Roads, buildings, trees; the highway is protected. */
  | { type: 'bulldoze'; rect: TileRect }
  /**
   * Utilities and every civic kind — parks and plazas (P2-02), police, fire station, school and
   * hospital (P2-04), recycling center and incinerator (P2-05); civic ones through `cmd-civic.ts`.
   * Footprint, price and needs come from `config/civic.ts`; a civic building starts as a construction
   * site. The footprint's empty zoned lots (R/C/I, an empty landfill) and trees are cleared as part of
   * it (DECISIONS P2-D53); R/C/I buildings in the way are demolished only with `replace` (the Shift of
   * the placement tools), at the bulldozer's price on top. Roads, the highway, utilities, civic
   * buildings and a landfill that holds waste are never cleared.
   */
  | { type: 'placeBuilding'; kind: PlaceableKind; x: number; y: number; replace?: boolean }
  /** Integer percent, clamped to the balance range. */
  | { type: 'setTaxRate'; zone: ZoneKey; rate: number }
  | { type: 'setCityName'; name: string }
  /**
   * Density of R/C/I tiles that are already zoned (`cmd-density.ts`), buildings kept (a higher building
   * stays, it just cannot grow further); a lot larger than 1×1 changes only as a whole (`partial_footprint` otherwise).
   */
  | { type: 'setZoneDensity'; rect: TileRect; density: ZoneDensity }
  /**
   * Empty land becomes landfill (special zone, not R/C/I; `cmd-landfill.ts`, P2-05) at
   * `money.landfill.zoneCost` a tile. Removing it is `dezone`, allowed once the tile holds no waste.
   */
  | { type: 'zoneLandfill'; rect: TileRect }
  /**
   * Funding of a department (`cmd-finance.ts`, P2-03, proto-3 P3-02): integer percent 0–120 (parks
   * 0–100), a multiple of `funding.step` (anything else is `invalid_value`, not clamped). Sets the
   * department's level and the funding of every one of its buildings (staff and fleet), so it undoes their
   * own levels. Free, allowed with negative funds; changes capacity and previews at once, the month's
   * expense at its close.
   */
  | { type: 'setFunding'; department: Department; level: number }
  /**
   * Funding of one building (`cmd-finance.ts`, P3-02): `funding` (staff) and/or `fleetFunding` (buses or
   * ambulances of a school or health building), 0–120 in steps of 5. Only kinds with funding of their own
   * (police, fire, schools, health, power plants, the waste-to-energy plant); it holds until the next
   * `setFunding` of the department. Free, like `setFunding`.
   */
  | { type: 'setBuildingFunding'; id: number; funding?: number; fleetFunding?: number }
  /**
   * A loan of `amount` (`cmd-finance.ts`, P3-03, GAME_DESIGN proto-3 §4): whole steps of 5 000 from 5 000 to
   * 200 000, at most 10 loans and 2 000 000 owed (`BALANCE.loans`); paid out at once as a loan draw, also
   * with negative funds; repaid by the SC4 annuity at every month close.
   */
  | { type: 'takeLoan'; amount: number }
  /**
   * Enacts an ordinance (`cmd-ordinances.ts`, P3-04, GAME_DESIGN proto-3 §6) at its one-off `enact` price (a
   * capital outflow): not in the city's first month, not one already in force, and only with the buildings
   * it requires. Its monthly price and effects start with the next month close.
   */
  | { type: 'enactOrdinance'; id: OrdinanceId }
  /** Repeals an ordinance in force at its one-off `repeal` price; the next close no longer charges or applies it. */
  | { type: 'repealOrdinance'; id: OrdinanceId }
  /**
   * Reverses one earlier build action (`cmd-undo.ts`, DECISIONS P2-D52) and refunds what it charged, while
   * the month it was applied in is still open and the world still shows what it did. `action` is the
   * record `applyCommandRecorded` returned for it; the session keeps those records (not saved).
   */
  | { type: 'undo'; action: UndoRecord }
  /**
   * Debug only (T12, `cmd-debug.ts`): any building on free tiles. Defaults: 1×1, stage 1, `active`, variant from the
   * simulation RNG; a zone building any lot up to 8×8 (P5-02).
   */
  | {
      type: 'debugSpawnBuilding';
      kind: BuildingKind;
      x: number;
      y: number;
      stage?: BuildingStage;
      /** Proto-5 (P5-00): a developer type of the zone (default: the zone's bridge type, DECISIONS P5-D17). */
      developer?: Developer;
      /** Proto-5 (P5-00): the side facing the road, 0..3 (default 0). */
      facing?: Facing;
      /** Zone buildings: the lot, 1..8 each side (`h` defaults to `w`); a utility's `w` must match its catalog size. */
      w?: number;
      h?: number;
      state?: BuildingState;
      variant?: number;
    }
  /**
   * Debug only (P4-03, `cmd-debug.ts`): sets the share of life a plant or water building has used, in millionths
   * (0..its end: 1 000 000 for a power plant, 1 100 000 for a water building) — for e2e, screenshots and fixture
   * recipes. A power plant set to its end explodes at the next month close.
   */
  | { type: 'debugSetWear'; id: number; wear: number };

export type CommandType = Command['type'];
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;

/** Every command type; the Record type keeps it in sync with the union at compile time. */
const COMMAND_TYPES: Record<CommandType, true> = {
  buildRoad: true,
  buildPowerLine: true,
  buildPipe: true,
  removePipes: true,
  zone: true,
  dezone: true,
  bulldoze: true,
  placeBuilding: true,
  setTaxRate: true,
  setCityName: true,
  setZoneDensity: true,
  zoneLandfill: true,
  setFunding: true,
  setBuildingFunding: true,
  takeLoan: true,
  enactOrdinance: true,
  repealOrdinance: true,
  undo: true,
  debugSpawnBuilding: true,
  debugSetWear: true,
};

/**
 * Commands whose contract is fixed (P2-00) but whose handler is not registered yet, with the task
 * that registers it: until then they answer `not_implemented`. The owner removes its entry.
 */
export const PLANNED_COMMANDS: Readonly<Partial<Record<CommandType, string>>> = {};

/** Civic kinds `placeBuilding` refuses with `not_implemented` until the task named here places them. */
export const PLANNED_PLACEMENTS: Readonly<Partial<Record<CivicKind, string>>> = {};

/** The build commands an `undo` can reverse (P2-D52): what they did is captured when they apply. */
export type UndoableCommand = CommandOf<'buildRoad' | 'buildPowerLine' | 'buildPipe' | 'zone' | 'zoneLandfill' | 'setZoneDensity' | 'placeBuilding'>;

/**
 * What an accepted build command did, enough to check that the world still shows it and to reverse it
 * (`cmd-undo.ts`, DECISIONS P2-D52). Plain JSON: it travels inside the `undo` command, so a replayed log
 * reverses the same thing. The refund is not stored: it is the command's price recomputed from BALANCE.
 */
export interface UndoRecord {
  /** The command it reverses (kind, zone, density, building kind and place). */
  cmd: UndoableCommand;
  /** Tick at which it was applied: it can be undone while the month of this tick is open. */
  tick: number;
  /** Tiles it changed (its validation's `affected`), in that order. */
  tiles: TileIndex[];
  /** Per tile, before the command: `zone + 8 × density code + 64 × tree + 16384 × power line + 32768 × pipe` (`packTile`). */
  before: number[];
  /** `setZoneDensity` only: per tile, the building on it then (0 for an empty lot) and its stage (0 without one). */
  buildings?: number[];
  levels?: number[];
  /** `nextBuildingId` right after it: buildings with this id or higher appeared later. */
  since: number;
  /** `placeBuilding` only: the id of the building it placed. */
  building?: number;
  /**
   * `placeBuilding` with `replace` only: how many R/C/I buildings it demolished to make room (≥ 1; absent
   * when none). Such a placement cannot be undone (`undo_demolished`, P2-D53).
   */
  demolished?: number;
}

export function isCommandType(type: unknown): type is CommandType {
  return typeof type === 'string' && Object.hasOwn(COMMAND_TYPES, type);
}

export type IssueCode =
  /** The whole operation costs more than the funds (or funds are negative, D-20): nothing applies. */
  | 'insufficient_funds'
  /** A building stands there (bulldoze first). */
  | 'occupied'
  /** Part of the path or rect is off the map (clipped), or all of it. */
  | 'out_of_bounds'
  /** The highway cannot be bulldozed. */
  | 'highway_protected'
  /** Zoning skips roads and the highway. */
  | 'on_road'
  /** The tile already has this zone: skipped for free. */
  | 'same_zone'
  /** The tile already has this zone and density: skipped for free (proto-2 §1). */
  | 'same_density'
  /** A building's lot only partly inside the rect: its tiles are skipped (density changes with the whole lot). */
  | 'partial_footprint'
  /** A landfill tile is skipped by R/C/I zoning and density (P2-05: free it and dezone first). */
  | 'special_zone'
  /**
   * P2-D53: R/C/I buildings under a placement; `placeBuilding` replaces them (demolishes and charges the
   * bulldozer's price) only when it says `replace` — the Shift of the placement tools.
   */
  | 'buildings_in_way'
  /** P4-01: a power line runs over the tile: a building is not placed on it (bulldoze the line first). */
  | 'power_line'
  /** P2-05: a landfill tile still holds waste: it cannot be dezoned, bulldozed or built over. */
  | 'landfill_not_empty'
  /** P3-09: a landfill tile would not be in a block of at least 2×2 landfill tiles (BALANCE §16 P). */
  | 'landfill_block'
  /** P3-02: no building with that id (bulldozed, or never there). */
  | 'unknown_building'
  /** P3-02: the building has no funding of its own (`funding`) or no buses or ambulances (`fleetFunding`). */
  | 'no_own_funding'
  /** P3-03: the loan amount is not a whole step of 5 000 within 5 000..200 000. */
  | 'loan_amount'
  /** P3-03: 10 loans are already being repaid. */
  | 'loan_limit'
  /** P3-03: with this loan the city would owe more than 2 000 000. */
  | 'debt_limit'
  /** P3-04: no ordinance can be enacted in the city's first month. */
  | 'ordinance_too_early'
  /** P3-04: the ordinance needs a building the city does not have (police, a park, a landfill and a gas plant, a recycling centre). */
  | 'ordinance_requires'
  /** P3-04: the ordinance is already in force. */
  | 'ordinance_in_force'
  /** P3-04: the ordinance is not in force, so there is nothing to repeal. */
  | 'ordinance_not_in_force'
  /** P5-01: the tile is water (zones, buildings, landfills need land; a road crosses water only on a bridge). */
  | 'on_water'
  /** P5-01: a road on water that is not a straight bridge with both ends on land (AP-45). */
  | 'bridge_shape'
  /** P5-01: a bridge over more water tiles than `terrain.bridge.maxLength` (AP-45). */
  | 'bridge_too_long'
  /** P5-01: too steep — a road climbs more than 4 m a tile, a zone's slope is over 8 m, a building's footprint rises over 4 m (AP-43). */
  | 'too_steep'
  /** P5-01: a beach needs water along one of its long sides (AP-58). */
  | 'beach_no_water'
  /** P2-D52: the month the action was applied in has closed (its upkeep and effects are booked). */
  | 'undo_expired'
  /** P2-D52: the tiles no longer show what the action did (bulldozed, rezoned, paved over…). */
  | 'undo_changed'
  /** P2-D52: a building appeared on the lots or along the road since, or one there grew. */
  | 'undo_built'
  /** P2-D53: the placement demolished buildings to make room: they cannot be brought back. */
  | 'undo_demolished'
  /** Valid command, but no tile would change. */
  | 'nothing_to_do'
  | 'invalid_value'
  | 'unknown_command'
  | 'not_implemented'
  | 'dev_only';

export interface Issue {
  code: IssueCode;
  /** Tiles the issue applies to (red in the tool preview). */
  tiles?: TileIndex[];
  /** Developer-facing detail; UI text comes from i18n by `code`. */
  detail?: string;
}

export interface ValidationResult {
  /** Whether the command can run at least partially. */
  ok: boolean;
  /** Total cost of what would actually change. */
  cost: number;
  /** Tiles that would actually change (for previews). */
  affected: TileIndex[];
  issues: Issue[];
  /** Money it gives back (only `undo`, P2-D52): booked against the open month's capital outflows. */
  refund?: number;
}

export function accepted(cost = 0, affected: TileIndex[] = [], issues: Issue[] = []): ValidationResult {
  return { ok: true, cost, affected, issues };
}

export function rejected(code: IssueCode, detail?: string): ValidationResult {
  return { ok: false, cost: 0, affected: [], issues: [detail === undefined ? { code } : { code, detail }] };
}
