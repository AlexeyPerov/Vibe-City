// Procedural decor (T10): template registry for thin instances and deterministic placement.
//
// - `DECOR_TEMPLATES` — trees (4 species), bushes (2) and a street lamp as `MeshData`, each with its
//   footprint radius; the renderer makes one host mesh per template for the whole map (D-17).
// - `treeTransforms(x, y, variant, seed)` — trees (and an undergrowth bush) of a `tree` layer tile.
// - `lampPositions(roadMask, x, y)` — street lamps on straight road tiles.
// - `decorMatrix(instance, out, offset)` — the thin-instance matrix of a placement.

export {
  buildDecorMesh,
  DECOR_BUDGET,
  DECOR_IDS,
  DECOR_TEMPLATES,
  decorBudget,
  decorTemplate,
  TREE_SPECIES,
  treeSpecies,
  type DecorId,
  type DecorKind,
  type DecorTemplate,
} from './templates.ts';
export {
  DECOR_SCALE_JITTER,
  decorMatrix,
  instancePoint,
  instanceRadius,
  LAMP_EDGE_OFFSET,
  lampPositions,
  TREE_SPACING,
  treeTransforms,
  UNDERGROWTH_CHANCE,
  type DecorInstance,
} from './placement.ts';
export { LAMP_ARM_REACH } from './lamps.ts';
