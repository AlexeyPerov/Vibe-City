// Player intents. Every world change goes through a Command: validate → apply at a tick boundary.

import type {
  BuildingKind,
  BuildingLevel,
  BuildingState,
  CivicKind,
  Department,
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
   * hospital (P2-04), recycling center and incinerator (P2-05), all through `cmd-civic.ts`. Footprint,
   * price and needs come from `config/civic.ts`; a civic building refuses zoned land and starts as a
   * construction site; nothing goes over a landfill that holds waste.
   */
  | { type: 'placeBuilding'; kind: PlaceableKind; x: number; y: number }
  /** Integer percent, clamped to the balance range. */
  | { type: 'setTaxRate'; zone: ZoneKey; rate: number }
  | { type: 'setCityName'; name: string }
  /**
   * Density of R/C/I tiles that are already zoned (`cmd-density.ts`), buildings kept (a higher building
   * stays, it just cannot grow further); a 2×2 changes only as a whole (`partial_footprint` otherwise).
   */
  | { type: 'setZoneDensity'; rect: TileRect; density: ZoneDensity }
  /**
   * Empty land becomes landfill (special zone, not R/C/I; `cmd-landfill.ts`, P2-05) at
   * `waste.landfill.zoneCost` a tile. Removing it is `dezone`, allowed once the tile holds no waste.
   */
  | { type: 'zoneLandfill'; rect: TileRect }
  /**
   * Funding of a department (`cmd-finance.ts`, P2-03): integer percent in `funding.min..max`, a multiple
   * of `funding.step` (anything else is `invalid_value`, not clamped). Free, allowed with negative
   * funds; changes capacity and previews at once, the month's expense at its close.
   */
  | { type: 'setFunding'; department: Department; level: number }
  /** The one loan of `BALANCE.loan` (P2-03): paid out at once as a loan draw; `loan_outstanding` while one runs. */
  | { type: 'takeLoan' }
  /**
   * Debug only (T12, `cmd-debug.ts`): any building on free tiles. Defaults: 1×1, stage 1 (a 2×2 zone
   * building is stage 3), `active`, variant from the simulation RNG.
   */
  | {
      type: 'debugSpawnBuilding';
      kind: BuildingKind;
      x: number;
      y: number;
      level?: BuildingLevel;
      w?: 1 | 2;
      state?: BuildingState;
      variant?: number;
    };

export type CommandType = Command['type'];
export type CommandOf<T extends CommandType> = Extract<Command, { type: T }>;

/** Every command type; the Record type keeps it in sync with the union at compile time. */
const COMMAND_TYPES: Record<CommandType, true> = {
  buildRoad: true,
  zone: true,
  dezone: true,
  bulldoze: true,
  placeBuilding: true,
  setTaxRate: true,
  setCityName: true,
  setZoneDensity: true,
  zoneLandfill: true,
  setFunding: true,
  takeLoan: true,
  debugSpawnBuilding: true,
};

/**
 * Commands whose contract is fixed (P2-00) but whose handler is not registered yet, with the task
 * that registers it: until then they answer `not_implemented`. The owner removes its entry.
 */
export const PLANNED_COMMANDS: Readonly<Partial<Record<CommandType, string>>> = {};

/** Civic kinds `placeBuilding` refuses with `not_implemented` until the task named here places them. */
export const PLANNED_PLACEMENTS: Readonly<Partial<Record<CivicKind, string>>> = {};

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
  /** A 2×2 building only partly inside the rect: its tiles are skipped (density changes as a whole). */
  | 'partial_footprint'
  /** A landfill tile is skipped by R/C/I zoning and density (P2-05: free it and dezone first). */
  | 'special_zone'
  /** A civic building does not go over R/C/I zoning: placing never clears a zone silently (proto-2 §2). */
  | 'zoned'
  /** P2-05: a landfill tile still holds waste: it cannot be dezoned, bulldozed or built over. */
  | 'landfill_not_empty'
  /** P2-03: a loan is outstanding; a second one is refused. */
  | 'loan_outstanding'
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
}

export function accepted(cost = 0, affected: TileIndex[] = [], issues: Issue[] = []): ValidationResult {
  return { ok: true, cost, affected, issues };
}

export function rejected(code: IssueCode, detail?: string): ValidationResult {
  return { ok: false, cost: 0, affected: [], issues: [detail === undefined ? { code } : { code, detail }] };
}
