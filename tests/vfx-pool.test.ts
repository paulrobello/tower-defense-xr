import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { createOcclusionController } from '../src/mr/occlusion.ts';
import {
  createCombatVfxPool,
  MAX_TOTAL_VFX_CAP,
  MAX_VFX_BLASTS,
  MAX_VFX_FLASHES,
  MAX_VFX_RINGS,
  MAX_VFX_SPARKS,
} from '../src/render/vfx-pool.ts';

const at = (x: number, y = 0.5): { x: number; y: number; z: number } => ({ x, y, z: -1 });
const up = { x: 0, y: 1, z: 0 };

describe('combat VFX pool', () => {
  it('holds each pool to its own size, however many effects are asked for', () => {
    const vfx = createCombatVfxPool(new THREE.Scene());
    for (let i = 0; i < 5000; i += 1) {
      vfx.spawnImpactBurst(at(i * 0.001), 0xffffff, 12);
      vfx.spawnMuzzleFlash(at(0), 0xffffff);
      vfx.spawnRailRings(at(0), at(1));
      vfx.spawnBlastSphere(at(0), 1, 0xffffff, 1);
    }
    vfx.tick(0.001);
    expect(vfx.stats.activeSparks).toBe(MAX_VFX_SPARKS);
    expect(vfx.stats.activeFlashes).toBe(MAX_VFX_FLASHES);
    expect(vfx.stats.activeRings).toBe(MAX_VFX_RINGS);
    expect(vfx.stats.activeBlasts).toBe(MAX_VFX_BLASTS);
    expect(vfx.stats.totalActive).toBe(MAX_TOTAL_VFX_CAP);
    vfx.dispose();
  });

  it('reports its counts in place, so a frame of ticking makes no new object', () => {
    const vfx = createCombatVfxPool(new THREE.Scene());
    const counts = vfx.stats;

    vfx.spawnImpactBurst(at(0), 0xffffff, 6);
    vfx.tick(0.016);
    expect(vfx.stats).toBe(counts);
    expect(counts.activeSparks).toBe(6);

    // A tick never advances more than a tenth of a second.
    for (let frame = 0; frame < 6; frame += 1) vfx.tick(0.1);
    expect(vfx.stats).toBe(counts);
    expect(counts.totalActive).toBe(0);

    vfx.spawnShockRing(at(0), up, 0.5, 0xffffff, 0.3);
    vfx.tick(0.016);
    expect(vfx.stats).toBe(counts);
    expect(counts.activeRings).toBe(1);

    vfx.clear();
    expect(vfx.stats).toBe(counts);
    expect(counts.totalActive).toBe(0);
    vfx.dispose();
  });

  it('spawns, ticks and clears without making geometry, buffers or meshes', () => {
    const vfx = createCombatVfxPool(new THREE.Group());
    const meshes = vfx.group.children.filter(
      (child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh,
    );
    expect(meshes).toHaveLength(4);
    // One entry per GPU resource the pools own.
    const resources = (): Array<object | undefined> =>
      meshes.flatMap((mesh) => [
        mesh.geometry,
        mesh.material,
        mesh.instanceMatrix.array,
        mesh.instanceColor?.array,
      ]);
    const before = resources();
    const children = [...vfx.group.children];

    for (let i = 0; i < 2000; i += 1) {
      vfx.spawnImpactBurst(at(i * 0.001), 0xffffff, 10);
      vfx.spawnMuzzleFlash(at(0), 0xffffff);
      vfx.spawnShellCasing(at(0), up);
      vfx.spawnDeathBurst(at(0), 0xffffff, true);
      vfx.spawnPlasmaExplosion(at(0), 0.8);
      vfx.spawnBlastSphere(at(0), 1, 0xffffff, 0.4);
      vfx.spawnRailRings(at(0), at(1));
      vfx.spawnShockRing(at(0), up, 0.5, 0xffffff, 0.3);
    }
    for (let frame = 0; frame < 200; frame += 1) vfx.tick(0.016);
    vfx.clear();

    const after = resources();
    expect(after).toHaveLength(before.length);
    expect(after.every((resource, index) => resource === before[index])).toBe(true);
    expect(vfx.group.children).toEqual(children);
    expect(vfx.drawCallCount).toBe(4);
    vfx.dispose();
  });

  it('disposes everything it made, releases its depth patches and leaves its parent', () => {
    const parent = new THREE.Group();
    const occlusion = createOcclusionController();
    const vfx = createCombatVfxPool(parent, occlusion);
    const meshes = vfx.group.children.filter(
      (child): child is THREE.InstancedMesh => child instanceof THREE.InstancedMesh,
    );
    const materials = meshes.map((mesh) => mesh.material as THREE.Material);
    expect(
      materials.every((material) => material.customProgramCacheKey?.().includes('rb-depth-occ')),
    ).toBe(true);

    const disposed: unknown[] = [];
    for (const mesh of meshes) {
      const material = mesh.material as THREE.Material;
      for (const resource of [mesh.geometry, material]) {
        resource.addEventListener('dispose', () => disposed.push(resource));
      }
    }
    expect(vfx.group.parent).toBe(parent);
    vfx.dispose();
    vfx.dispose();

    expect(disposed).toHaveLength(meshes.length * 2);
    expect(vfx.group.parent).toBeNull();
    expect(vfx.group.children).toHaveLength(0);
    // The depth patch is a change to the material itself, so it has to be handed back.
    expect(
      materials.some((material) => material.customProgramCacheKey?.().includes('rb-depth-occ')),
    ).toBe(false);
    expect(() => {
      vfx.spawnImpactBurst(at(0), 0xffffff);
      vfx.tick(0.016);
    }).not.toThrow();
    expect(vfx.stats.totalActive).toBe(0);
    occlusion.dispose();
  });
});

describe('combat VFX draw budget', () => {
  it('draws its flat rings in one pass although they show both sides', () => {
    const vfx = createCombatVfxPool(new THREE.Scene());
    const ring = vfx.group.getObjectByName('vfx-instanced-rings') as THREE.Mesh<
      THREE.BufferGeometry,
      THREE.MeshBasicMaterial
    >;
    expect(ring.material.side).toBe(THREE.DoubleSide);
    expect(ring.material.forceSinglePass).toBe(true);
    vfx.dispose();
  });
});
