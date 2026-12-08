import type * as THREE from 'three';
import type { StagedShaders } from '../xr/placement.ts';

/** Resolves once every label under `roots` has shaped its text, which starts when it is drawn. */
export function waitForLabels(roots: Iterable<THREE.Object3D>): Promise<void> {
  const pending: Promise<void>[] = [];
  for (const root of roots) {
    root.traverse((node) => {
      if (node.userData.labelSyncPromise instanceof Promise) {
        pending.push(node.userData.labelSyncPromise as Promise<void>);
      }
    });
  }
  return Promise.all(pending).then(() => undefined);
}

/**
 * Puts parts up for the load veil that launch would otherwise never draw. The XR overlay is
 * invisible outside a session, so a panel waiting in it keeps its buffers and textures until the
 * first frame that shows it. Drawn once under the veil, that frame costs nothing later.
 */
export function stageHiddenParts(
  overlay: THREE.Object3D,
  roots: readonly THREE.Object3D[],
): StagedShaders {
  const restore: Array<() => void> = [];
  const keep = (object: THREE.Object3D, unculled: boolean): void => {
    const { visible, frustumCulled } = object;
    object.visible = true;
    // A part waiting outside the camera's view is still drawn, and so still uploads.
    if (unculled) object.frustumCulled = false;
    restore.push(() => {
      object.visible = visible;
      object.frustumCulled = frustumCulled;
    });
  };
  keep(overlay, false);
  for (const root of roots) root.traverse((node) => keep(node, true));
  return {
    settle: () => waitForLabels(roots),
    unstage() {
      for (const undo of restore) undo();
    },
  };
}
