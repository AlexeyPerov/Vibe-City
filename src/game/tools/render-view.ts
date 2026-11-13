// Connects the ToolController to the Babylon renderer: grid, hover frame and the preview meshes.
// Kept apart from index.ts so the controller and its tests stay free of Babylon.

import { ToolPreviews } from '../../render/previews.ts';
import type { Renderer } from '../../render/renderer.ts';
import type { ToolView } from './index.ts';

export interface RendererToolView extends ToolView {
  readonly previews: ToolPreviews;
  dispose(): void;
}

export function createToolView(renderer: Renderer): RendererToolView {
  const previews = new ToolPreviews(renderer.scene);
  let cameraVersion = -1;
  const offZoom = renderer.onBeforeFrame(() => {
    if (renderer.camera.version === cameraVersion) return;
    cameraVersion = renderer.camera.version;
    previews.setWorldPerPixel(renderer.camera.worldPerPixel);
  });
  return {
    previews,
    onBeforeFrame: (cb) => renderer.onBeforeFrame(cb),
    setGridForced: (forced) => renderer.grid.setForced(forced),
    setZoningView: (on) => renderer.setZoningView(on),
    setHoverFrame: (rect) => (rect ? renderer.hover.show(rect) : renderer.hover.hide()),
    showPreview: (tiles) => previews.show(tiles),
    dispose() {
      offZoom();
      previews.dispose();
    },
  };
}
