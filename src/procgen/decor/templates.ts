// Decor template registry (D-17, D-18): one MeshData per template, drawn by the renderer as one
// host mesh with thin instances over the whole map. Templates are fixed: variety comes from the
// instance rotation and scale (placement.ts), so they are built once from constant seeds.

import { fork, type RngState } from '../../core/rng.ts';
import { MeshBuilder, meshBounds, type AoOptions, type MeshData } from '../mesh-data.ts';
import { floweringBush, roundBush } from './bushes.ts';
import { streetLamp } from './lamps.ts';
import { deciduousTree, poplarTree, shrubTree, spruceTree } from './trees.ts';

export type DecorId =
  | 'tree-deciduous'
  | 'tree-spruce'
  | 'tree-poplar'
  | 'tree-shrub'
  | 'bush-round'
  | 'bush-flowering'
  | 'street-lamp';

export type DecorKind = 'tree' | 'bush' | 'lamp';

export interface DecorTemplate {
  readonly id: DecorId;
  readonly kind: DecorKind;
  /** Display name (gallery). */
  readonly name: string;
  /** Shared by every instance: never mutate. Origin at the foot, y = 0 is the ground. */
  readonly meshData: MeshData;
  /** Largest horizontal distance of any vertex from the origin, at scale 1. */
  readonly footprintRadius: number;
  /** Tallest vertex at scale 1. */
  readonly height: number;
}

/** Triangle budgets (T10). */
export const DECOR_BUDGET: Readonly<Record<DecorKind, number>> = { tree: 250, bush: 80, lamp: 120 };

interface Recipe {
  readonly kind: DecorKind;
  readonly name: string;
  /** Seed salt: changing one template never reshuffles another. */
  readonly salt: number;
  readonly build: (b: MeshBuilder, rng: RngState) => void;
}

const RECIPES: Readonly<Record<DecorId, Recipe>> = {
  'tree-deciduous': { kind: 'tree', name: 'Deciduous tree', salt: 1, build: deciduousTree },
  'tree-spruce': { kind: 'tree', name: 'Spruce', salt: 2, build: spruceTree },
  'tree-poplar': { kind: 'tree', name: 'Poplar', salt: 3, build: poplarTree },
  'tree-shrub': { kind: 'tree', name: 'Shrub tree', salt: 4, build: shrubTree },
  'bush-round': { kind: 'bush', name: 'Round bush', salt: 5, build: roundBush },
  'bush-flowering': { kind: 'bush', name: 'Flowering bush', salt: 6, build: floweringBush },
  'street-lamp': { kind: 'lamp', name: 'Street lamp', salt: 7, build: streetLamp },
};

export const DECOR_IDS = Object.keys(RECIPES) as readonly DecorId[];

/** Tree species by the world's `tree` layer value 1..4 (GAME_DESIGN §2, §13). */
export const TREE_SPECIES: readonly DecorId[] = ['tree-deciduous', 'tree-spruce', 'tree-poplar', 'tree-shrub'];

const DECOR_SEED = 0xdec0;
/**
 * Baked AO for decor: lower and weaker than on buildings (DEFAULT_AO 0.28 / 0.32). Bushes are
 * entirely below the building AO height and came out almost black at the sides with it.
 */
export const DECOR_AO: AoOptions = { height: 0.2, strength: 0.22 };

/** Builds a template mesh. Pure: every call returns byte-identical arrays. */
export function buildDecorMesh(id: DecorId): MeshData {
  const recipe = RECIPES[id];
  const b = new MeshBuilder({ ao: DECOR_AO });
  recipe.build(b, fork(DECOR_SEED, recipe.salt));
  return b.build();
}

function horizontalRadius(mesh: MeshData): number {
  const p = mesh.positions;
  let r = 0;
  for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i]!, p[i + 2]!));
  return r;
}

function makeTemplate(id: DecorId): DecorTemplate {
  const { kind, name } = RECIPES[id];
  const meshData = buildDecorMesh(id);
  return { id, kind, name, meshData, footprintRadius: horizontalRadius(meshData), height: meshBounds(meshData).max[1] };
}

/** Every template, in `DECOR_IDS` order. */
export const DECOR_TEMPLATES: readonly DecorTemplate[] = DECOR_IDS.map(makeTemplate);

const BY_ID = new Map<DecorId, DecorTemplate>(DECOR_TEMPLATES.map((t) => [t.id, t]));

export function decorTemplate(id: DecorId): DecorTemplate {
  const t = BY_ID.get(id);
  if (!t) throw new RangeError(`decorTemplate: unknown id "${id}"`);
  return t;
}

export function decorBudget(id: DecorId): number {
  return DECOR_BUDGET[RECIPES[id].kind];
}

/** Template of a `tree` layer value (1..N; species repeat past 4), or null for 0 (no tree). */
export function treeSpecies(variant: number): DecorId | null {
  if (!Number.isInteger(variant) || variant <= 0) return null;
  return TREE_SPECIES[(variant - 1) % TREE_SPECIES.length]!;
}
