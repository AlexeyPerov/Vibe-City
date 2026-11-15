// Hue-independent patterns over flat tiles (P2-D59): diagonal stripes or a cross-hatch in world space,
// darkening the colour under them, so a map state or a refused preview tile reads without telling red
// from green. A material plugin on the existing unlit materials — no texture, no extra mesh or draw
// call: the overlay blocks pick a pattern per tile from a per-vertex `tilePattern` attribute (written
// with the colours), a preview layer has one pattern for all its quads. Geometry and ink share are the
// pure constants of overlay-modes.ts, which the legend swatches use too. GLSL only (the engine is WebGL 2).

import type { Material } from '@babylonjs/core/Materials/material';
import type { MaterialDefines } from '@babylonjs/core/Materials/materialDefines';
import { MaterialPluginBase } from '@babylonjs/core/Materials/materialPluginBase';
import { ShaderLanguage } from '@babylonjs/core/Materials/shaderLanguage';
import { CROSS_DUTY, PATTERN_DUTY, PATTERN_INK, PATTERN_PERIOD, patternCode, type TilePattern } from './overlay-modes.ts';

/** Vertex buffer kind of the per-tile pattern code (one float per vertex). */
export const TILE_PATTERN_KIND = 'tilePattern';

const glslFloat = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v));

/**
 * Stripes along `3x + z = const` rise at 45° on screen under the isometric camera (overlay-modes.ts); the
 * cross adds the mirrored `x + 3z`. Edges are antialiased with `fwidth`, and stripes thinner than about two
 * pixels fade to their average ink, so a far zoom shows a darker tint rather than moiré.
 */
const FRAGMENT_DEFINITIONS = `
#ifdef TILEPATTERN_ATTR
varying float vTilePattern;
#endif
float tilePatternStripes(float u, float duty) {
  float w = fwidth(u);
  float d = abs(fract(u) - 0.5);
  float band = 1.0 - smoothstep(duty * 0.5 - w, duty * 0.5 + w, d);
  return mix(band, duty, smoothstep(0.25, 0.5, w));
}
float tilePatternMask(vec2 p, float kind) {
  float u = (3.0 * p.x + p.y) / ${glslFloat(PATTERN_PERIOD)};
  if (kind < 1.5) return tilePatternStripes(u, ${glslFloat(PATTERN_DUTY)});
  float v = (p.x + 3.0 * p.y) / ${glslFloat(PATTERN_PERIOD)};
  return max(tilePatternStripes(u, ${glslFloat(CROSS_DUTY)}), tilePatternStripes(v, ${glslFloat(CROSS_DUTY)}));
}
`;

const FRAGMENT_BEFORE_FOG = `
#ifdef TILEPATTERN_ATTR
float tilePatternKind = floor(vTilePattern + 0.5);
#else
float tilePatternKind = float(TILEPATTERN_KIND);
#endif
if (tilePatternKind > 0.5) color.rgb *= 1.0 - ${glslFloat(PATTERN_INK)} * tilePatternMask(vPositionW.xz, tilePatternKind);
`;

/**
 * Patterns for one material: `'attribute'` reads the per-vertex `tilePattern` code of each tile (the
 * overlay), a pattern name draws it on every fragment (a preview layer).
 */
export class TilePatternPlugin extends MaterialPluginBase {
  readonly #attribute: boolean;
  readonly #kind: number;

  constructor(material: Material, pattern: TilePattern | 'attribute') {
    super(material, 'TilePattern', 200, { TILEPATTERN_ATTR: false, TILEPATTERN_KIND: 0 });
    this.#attribute = pattern === 'attribute';
    this.#kind = pattern === 'attribute' ? 0 : patternCode(pattern);
    this._enable(true);
  }

  override getClassName(): string {
    return 'TilePatternPlugin';
  }

  override isCompatible(shaderLanguage: ShaderLanguage): boolean {
    return shaderLanguage === ShaderLanguage.GLSL;
  }

  override prepareDefines(defines: MaterialDefines): void {
    defines['TILEPATTERN_ATTR'] = this.#attribute;
    defines['TILEPATTERN_KIND'] = this.#kind;
  }

  override getAttributes(attributes: string[]): void {
    if (this.#attribute) attributes.push(TILE_PATTERN_KIND);
  }

  override getCustomCode(shaderType: string): { [pointName: string]: string } | null {
    if (shaderType === 'vertex') {
      return {
        CUSTOM_VERTEX_DEFINITIONS: `
#ifdef TILEPATTERN_ATTR
attribute float ${TILE_PATTERN_KIND};
varying float vTilePattern;
#endif
`,
        CUSTOM_VERTEX_MAIN_BEGIN: `
#ifdef TILEPATTERN_ATTR
vTilePattern = ${TILE_PATTERN_KIND};
#endif
`,
      };
    }
    return { CUSTOM_FRAGMENT_DEFINITIONS: FRAGMENT_DEFINITIONS, CUSTOM_FRAGMENT_BEFORE_FOG: FRAGMENT_BEFORE_FOG };
  }
}
