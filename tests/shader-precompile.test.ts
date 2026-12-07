import * as THREE from 'three';
import { type GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OcclusionController } from '../src/mr/occlusion.ts';
import { createRuntimeAssetLibrary } from '../src/render/asset-loader.ts';
import { createBlockoutRenderer } from '../src/render/blockouts.ts';
import { createCombatVfxPool } from '../src/render/vfx-pool.ts';

const STAGING_NAME = '__shader-precompile-staging';

function rigidModel(material: THREE.Material): THREE.Group {
  const group = new THREE.Group();
  group.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material));
  return group;
}

function skinnedModel(material: THREE.Material): THREE.Group {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0, 1, 0], 3),
  );
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 0, 0, 0], 4));
  geometry.setAttribute(
    'skinWeight',
    new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4),
  );
  const bone = new THREE.Bone();
  const mesh = new THREE.SkinnedMesh(geometry, material);
  mesh.add(bone);
  mesh.bind(new THREE.Skeleton([bone]));
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

function gltfOf(scene: THREE.Object3D): GLTF {
  return { scene, animations: [] } as unknown as GLTF;
}

describe('Shader precompilation behind the load veil', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("stages every template's meshes, skinned ones included, so the veil compiles their shaders", async () => {
    const turretMaterial = new THREE.MeshStandardMaterial({ name: 'turret' });
    const crawlerMaterial = new THREE.MeshStandardMaterial({ name: 'crawler' });
    const crawlerFarMaterial = new THREE.MeshStandardMaterial({ name: 'crawler-far' });
    const gltfByUrl: Record<string, GLTF> = {
      '/turret.glb': gltfOf(rigidModel(turretMaterial)),
      '/crawler.glb': gltfOf(skinnedModel(crawlerMaterial)),
      '/crawler-lod1.glb': gltfOf(skinnedModel(crawlerFarMaterial)),
    };
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async (url) => {
      const gltf = gltfByUrl[url];
      if (!gltf) throw new Error(`unexpected model url ${url}`);
      return gltf;
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const manifest = {
          version: 1,
          basisTranscoderDir: '/assets/basis/',
          models: [
            {
              id: 'turret',
              lod: 0,
              path: '/turret.glb',
              sha256: 'a',
              bytes: 1,
              animations: [],
            },
            {
              id: 'crawler',
              lod: 0,
              path: '/crawler.glb',
              sha256: 'b',
              bytes: 1,
              animations: [],
            },
            {
              id: 'crawler',
              lod: 1,
              path: '/crawler-lod1.glb',
              sha256: 'c',
              bytes: 1,
              animations: [],
            },
          ],
          materials: [],
          extras: {},
        };
        return new Response(JSON.stringify(manifest), {
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const assets = createRuntimeAssetLibrary({ manifestUrl: '/assets/manifest.json' });
    expect(await assets.loadAll()).toBe(true);

    // What the renderer is handed while the veil is up.
    let stagedMaterials = new Set<THREE.Material>();
    let stagedSkinned = 0;
    const renderer = {
      compileAsync: vi.fn(async (scene: THREE.Object3D) => {
        const staging = scene.getObjectByName(STAGING_NAME);
        stagedMaterials = new Set();
        stagedSkinned = 0;
        staging?.traverse((node) => {
          if (!(node instanceof THREE.Mesh)) return;
          for (const material of [node.material].flat()) stagedMaterials.add(material);
          if (node instanceof THREE.SkinnedMesh) stagedSkinned += 1;
        });
      }),
    } as unknown as THREE.WebGLRenderer;
    const scene = new THREE.Scene();

    await assets.precompile(renderer, scene, new THREE.PerspectiveCamera());

    // The template materials themselves, so every instance shares these programs.
    expect([...stagedMaterials]).toEqual(
      expect.arrayContaining([turretMaterial, crawlerMaterial, crawlerFarMaterial]),
    );
    expect(stagedMaterials.size).toBe(3);
    expect(stagedSkinned).toBe(2);
    expect(scene.getObjectByName(STAGING_NAME)).toBeUndefined();
    assets.dispose();
  });

  it('also compiles the depth-occlusion variant that runtime instances carry', async () => {
    const turretMaterial = new THREE.MeshStandardMaterial({ name: 'turret' });
    vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async () =>
      gltfOf(rigidModel(turretMaterial)),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const manifest = {
          version: 1,
          basisTranscoderDir: '/assets/basis/',
          models: [
            { id: 'turret', lod: 0, path: '/turret.glb', sha256: 'a', bytes: 1, animations: [] },
          ],
          materials: [],
          extras: {},
        };
        return new Response(JSON.stringify(manifest), {
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    const assets = createRuntimeAssetLibrary({ manifestUrl: '/assets/manifest.json' });
    expect(await assets.loadAll()).toBe(true);
    const occlusion = {
      uniforms: {
        uRbOccEnabled: { value: 0 },
        uRbDepthTex: { value: null },
        uRbDepthArrayTex: { value: null },
        uRbDepthEncoding: { value: 0 },
        uRbDepthArrayLayer: { value: 0 },
        uRbDepthTexSize: { value: new THREE.Vector2() },
        uRbNormDepthFromNormView: { value: new THREE.Matrix4() },
        uRbRawValueToMeters: { value: new THREE.Vector4() },
      },
    } as unknown as OcclusionController;
    let staged: THREE.Material[] = [];
    let stagedKeys: string[] = [];
    let disposed: Set<THREE.Material> | undefined;
    const renderer = {
      compileAsync: vi.fn(async (scene: THREE.Object3D) => {
        staged = [];
        scene.getObjectByName(STAGING_NAME)?.traverse((node) => {
          if (node instanceof THREE.Mesh) staged.push(...[node.material].flat());
        });
        stagedKeys = staged.map((material) => material.customProgramCacheKey());
        // A disposed material takes its compiled program with it.
        disposed ??= new Set();
        for (const material of staged) {
          material.addEventListener('dispose', () => disposed?.add(material));
        }
      }),
    } as unknown as THREE.WebGLRenderer;

    await assets.precompile(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), {
      occlusion,
    });

    // One program for the plain material, one for the patched copy an instance wears in XR.
    expect(staged).toContain(turretMaterial);
    expect(stagedKeys.some((key) => key.endsWith('rb-depth-occ:world-object'))).toBe(true);
    for (const variant of staged) {
      if (variant === turretMaterial) continue;
      expect(variant.customProgramCacheKey()).not.toContain('rb-depth-occ');
    }
    // The program only survives while its material does: until the library is disposed.
    expect([...(disposed ?? [])]).toEqual([]);
    assets.dispose();
    expect(disposed?.size).toBe(staged.length);
  });

  it('gives the VFX pools their per-instance colours at creation, so the veil compiles the variant combat uses', () => {
    const scene = new THREE.Scene();
    const vfx = createCombatVfxPool(scene);

    for (const name of ['vfx-instanced-sparks', 'vfx-instanced-flashes', 'vfx-instanced-rings']) {
      const mesh = scene.getObjectByName(name);
      expect(mesh, name).toBeInstanceOf(THREE.InstancedMesh);
      expect((mesh as THREE.InstancedMesh).instanceColor, name).not.toBeNull();
    }
    vfx.dispose();
  });

  it('gives the enemy health bars their per-instance colours at creation', () => {
    const scene = new THREE.Scene();
    const renderer = createBlockoutRenderer(scene);

    for (const name of ['instanced-enemy-hp-fill']) {
      const mesh = scene.getObjectByName(name);
      expect(mesh, name).toBeInstanceOf(THREE.InstancedMesh);
      expect((mesh as THREE.InstancedMesh).instanceColor, name).not.toBeNull();
    }
    renderer.dispose?.();
  });
});
