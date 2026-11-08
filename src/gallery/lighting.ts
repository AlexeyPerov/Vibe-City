// LOCAL COPY of the game lighting (ARCHITECTURE §7): hemispheric fill + warm directional sun with
// PCF shadows (2048). src/render/lighting.ts does not exist yet (T02); once it lands, the gallery
// should import it instead so both pages always light buildings the same way.

import { Color3 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator';
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent';
import type { Scene } from '@babylonjs/core/scene';

export interface Lighting {
  fill: HemisphericLight;
  sun: DirectionalLight;
  shadows: ShadowGenerator;
}

/** Sun from the camera's right shoulder: both visible walls are lit, shadows fall away from view. */
export const SUN_DIRECTION = new Vector3(-0.62, -1, 0.38).normalize();

export function createLighting(scene: Scene): Lighting {
  const fill = new HemisphericLight('fill', new Vector3(0.15, 1, -0.25), scene);
  fill.intensity = 0.62;
  fill.diffuse = new Color3(0.93, 0.95, 1);
  fill.groundColor = new Color3(0.42, 0.42, 0.4);
  fill.specular = Color3.Black();

  const sun = new DirectionalLight('sun', SUN_DIRECTION.clone(), scene);
  sun.position = SUN_DIRECTION.scale(-60);
  sun.intensity = 1.05;
  sun.diffuse = new Color3(1, 0.94, 0.84);
  sun.specular = new Color3(0.25, 0.24, 0.22);

  const shadows = new ShadowGenerator(2048, sun);
  shadows.usePercentageCloserFiltering = true;
  shadows.filteringQuality = ShadowGenerator.QUALITY_MEDIUM;
  shadows.bias = 0.0008;
  shadows.normalBias = 0.008;
  shadows.setDarkness(0.35);
  return { fill, sun, shadows };
}
