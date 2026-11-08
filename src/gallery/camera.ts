// Gallery camera: orthographic ArcRotateCamera that starts at the game's iso angle, rotates with
// the left mouse button, pans with the right one and zooms the ortho size with the wheel.
// (The game camera is fixed; rotation exists only here, for review.)

import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';

export const ISO_ALPHA = -Math.PI / 4;
export const ISO_BETA = Math.PI / 3;
const RADIUS = 120;

export interface GalleryCamera {
  camera: ArcRotateCamera;
  /** Frames an axis-aligned box at the iso angle. */
  fit(min: readonly number[], max: readonly number[]): void;
  /** Re-applies the ortho extents after a canvas resize. */
  resize(): void;
}

export function createCamera(scene: Scene, canvas: HTMLCanvasElement): GalleryCamera {
  const camera = new ArcRotateCamera('gallery-camera', ISO_ALPHA, ISO_BETA, RADIUS, Vector3.Zero(), scene);
  camera.mode = Camera.ORTHOGRAPHIC_CAMERA;
  camera.minZ = 1;
  camera.maxZ = RADIUS * 2.5;
  camera.lowerBetaLimit = 0.15;
  camera.upperBetaLimit = Math.PI / 2 - 0.05;
  camera.inputs.removeByType('ArcRotateCameraMouseWheelInput');
  camera.panningInertia = 0.5;
  camera.attachControl(true);
  let half = 10;

  const apply = (): void => {
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    camera.orthoTop = half;
    camera.orthoBottom = -half;
    camera.orthoLeft = -half * aspect;
    camera.orthoRight = half * aspect;
    // One pixel of drag moves the view by about one pixel.
    camera.panningSensibility = (canvas.clientHeight / (2 * half)) * 2;
  };

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      half = Math.min(80, Math.max(0.8, half * Math.exp(e.deltaY * 0.0012)));
      apply();
    },
    { passive: false },
  );

  const fit = (min: readonly number[], max: readonly number[]): void => {
    camera.alpha = ISO_ALPHA;
    camera.beta = ISO_BETA;
    const center = new Vector3((min[0]! + max[0]!) / 2, (max[1]! - min[1]!) * 0.3, (min[2]! + max[2]!) / 2);
    camera.setTarget(center);
    // Extent of the box along the camera's right and up axes.
    const forward = new Vector3(
      -Math.cos(ISO_ALPHA) * Math.sin(ISO_BETA),
      -Math.cos(ISO_BETA),
      -Math.sin(ISO_ALPHA) * Math.sin(ISO_BETA),
    );
    const right = new Vector3(1, 0, 1).normalize();
    const up = Vector3.Cross(forward, right).normalize();
    let w = 0;
    let h = 0;
    for (let i = 0; i < 8; i++) {
      const p = new Vector3(i & 1 ? max[0]! : min[0]!, i & 2 ? max[1]! : min[1]!, i & 4 ? max[2]! : min[2]!).subtract(center);
      w = Math.max(w, Math.abs(Vector3.Dot(p, right)));
      h = Math.max(h, Math.abs(Vector3.Dot(p, up)));
    }
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    half = Math.max(h, w / aspect) * 1.06 + 0.3;
    apply();
  };

  apply();
  return { camera, fit, resize: apply };
}
