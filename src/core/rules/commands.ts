// Player intents. Every world change goes through a Command: validate → apply at a tick boundary.

import type { BuildingKind, BuildingLevel, BuildingState, TileCoord, TileIndex, TileRect, UtilityKind, ZoneKey } from '../types.ts';

export type Command =
  /** L-shaped path from the road tool. */
  | { type: 'buildRoad'; path: TileCoord[] }
  | { type: 'zone'; rect: TileRect; zone: ZoneKey }
  | { type: 'dezone'; rect: TileRect }
  /** Roads, buildings, trees; the highway is protected. */
  | { type: 'bulldoze'; rect: TileRect }
  | { type: 'placeBuilding'; kind: UtilityKind; x: number; y: number }
  /** Integer percent, clamped to the balance range. */
  | { type: 'setTaxRate'; zone: ZoneKey; rate: number }
  | { type: 'setCityName'; name: string }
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
  debugSpawnBuilding: true,
};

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
