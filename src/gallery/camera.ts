// Gallery camera: orthographic ArcRotateCamera that starts at the game's iso angle, rotates with
// the left mouse button, pans with the right one and zooms the ortho size with the wheel.
// (The game camera is fixed; rotation exists only here, for review.)

import { ArcRotateCamera } from '@babylonjs/core/Cameras/arcRotateCamera';
import { Camera } from '@babylonjs/core/Cameras/camera';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import type { Scene } from '@babylonjs/core/scene';
import { ISO_ALPHA, ISO_BETA } from '../render/camera.ts';
const RADIUS = 120;

export interface GalleryCamera {
  camera: ArcRotateCamera;
  /** Frames a set of world points at the iso angle (box corners, or tile corners of a layout). */
  fitPoints(points: readonly (readonly number[])[]): void;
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

  const fitPoints = (points: readonly (readonly number[])[]): void => {
    if (points.length === 0) return;
    camera.alpha = ISO_ALPHA;
    camera.beta = ISO_BETA;
    // Screen axes of the iso view; the target goes to the middle of the points' screen extent.
    const forward = new Vector3(
      -Math.cos(ISO_ALPHA) * Math.sin(ISO_BETA),
      -Math.cos(ISO_BETA),
      -Math.sin(ISO_ALPHA) * Math.sin(ISO_BETA),
    );
    const right = new Vector3(1, 0, 1).normalize();
    const up = Vector3.Cross(forward, right).normalize();
    const lo = [Infinity, Infinity];
    const hi = [-Infinity, -Infinity];
    let ground = new Vector3(0, 0, 0);
    for (const q of points) {
      const p = new Vector3(q[0]!, q[1]!, q[2]!);
      const r = Vector3.Dot(p, right);
      const u = Vector3.Dot(p, up);
      lo[0] = Math.min(lo[0]!, r);
      hi[0] = Math.max(hi[0]!, r);
      lo[1] = Math.min(lo[1]!, u);
      hi[1] = Math.max(hi[1]!, u);
      ground = ground.add(p);
    }
    ground = ground.scale(1 / points.length);
    // Any point on the view ray through the screen centre will do; keep it near the content.
    const mid = right.scale((lo[0]! + hi[0]!) / 2).add(up.scale((lo[1]! + hi[1]!) / 2));
    const center = mid.add(forward.scale(Vector3.Dot(ground.subtract(mid), forward)));
    camera.setTarget(center);
    const w = (hi[0]! - lo[0]!) / 2;
    const h = (hi[1]! - lo[1]!) / 2;
    const aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    half = Math.max(h, w / aspect) * 1.06 + 0.3;
    apply();
  };

  apply();
  return { camera, fitPoints, resize: apply };
}
