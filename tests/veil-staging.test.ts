import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { stageHiddenParts, waitForLabels } from '../src/ui/veil-staging.ts';

interface Parts {
  overlay: THREE.Group;
  panel: THREE.Group;
  plate: THREE.Mesh;
  label: THREE.Mesh;
  hiddenButton: THREE.Mesh;
}

function hiddenPanel(): Parts {
  const overlay = new THREE.Group();
  overlay.visible = false;
  const panel = new THREE.Group();
  panel.visible = false;
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  const label = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  label.frustumCulled = false;
  const hiddenButton = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  hiddenButton.visible = false;
  panel.add(plate, label, hiddenButton);
  overlay.add(panel);
  return { overlay, panel, plate, label, hiddenButton };
}

describe('veil staging', () => {
  it('shows hidden parts under a hidden overlay and hands every flag back on unstage', () => {
    const { overlay, panel, plate, label, hiddenButton } = hiddenPanel();
    const staged = stageHiddenParts(overlay, [panel]);

    expect(overlay.visible).toBe(true);
    expect(panel.visible).toBe(true);
    expect(hiddenButton.visible).toBe(true);
    // Wherever a part waits outside the camera, it is still drawn, so its buffers upload.
    expect(plate.frustumCulled).toBe(false);
    expect(label.frustumCulled).toBe(false);

    staged.unstage();
    expect(overlay.visible).toBe(false);
    expect(panel.visible).toBe(false);
    expect(hiddenButton.visible).toBe(false);
    expect(plate.frustumCulled).toBe(true);
    expect(label.frustumCulled).toBe(false);
    // Nothing outside the named roots is touched.
    expect(overlay.frustumCulled).toBe(true);
  });

  it('draws a part that is already visible without forgetting it was', () => {
    const overlay = new THREE.Group();
    overlay.visible = true;
    const panel = new THREE.Group();
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
    mesh.frustumCulled = false;
    panel.add(mesh);
    overlay.add(panel);

    const staged = stageHiddenParts(overlay, [panel]);
    staged.unstage();

    expect(overlay.visible).toBe(true);
    expect(panel.visible).toBe(true);
    expect(mesh.frustumCulled).toBe(false);
  });

  it('waits until every label under the roots has shaped its text', async () => {
    let shaped: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      shaped = resolve;
    });
    const panel = new THREE.Group();
    const label = new THREE.Object3D();
    label.userData.labelSyncPromise = pending;
    panel.add(new THREE.Object3D(), label);
    const settled = vi.fn();
    const waiting = waitForLabels([panel, new THREE.Group()]).then(settled);

    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    shaped?.();
    await waiting;
    expect(settled).toHaveBeenCalledOnce();
  });
});
