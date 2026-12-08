import { Box3, Matrix4, Ray, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createRoomMeshRaycast, getRoomMeshTree } from '../src/mr/mesh-raycast.ts';
import type { RoomSurface, RoomSurfaceModel } from '../src/mr/room-scan.ts';
import {
  fastest,
  gridPatch,
  type MeshGeometry,
  octreeBuildMs,
  seededRandom,
} from './room-mesh-fixtures.ts';

function fastestBuildMs(vertices: Float32Array, indices: Uint32Array, runs: number): number {
  const samples: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    getRoomMeshTree(new Float32Array(vertices), new Uint32Array(indices), 1);
    samples.push(performance.now() - started);
  }
  return fastest(samples);
}

function meshSurface(geometry: MeshGeometry, worldMatrix: Matrix4): RoomSurface {
  const position = new Vector3();
  const bounds = new Box3();
  for (let offset = 0; offset < geometry.vertices.length; offset += 3) {
    bounds.expandByPoint(position.fromArray(geometry.vertices, offset).applyMatrix4(worldMatrix));
  }
  return {
    meshVertices: geometry.vertices,
    meshIndices: geometry.indices,
    meshWorldMatrix: worldMatrix,
    bounds,
  } as unknown as RoomSurface;
}

function trueDistance(
  meshes: readonly { geometry: MeshGeometry; worldMatrix: Matrix4 }[],
  worldRay: Ray,
  maxDistance: number,
): number | null {
  let best = Infinity;
  const point = new Vector3();
  for (const { geometry, worldMatrix } of meshes) {
    const localRay = worldRay.clone().applyMatrix4(worldMatrix.clone().invert());
    for (let i = 0; i + 2 < geometry.indices.length; i += 3) {
      const corner = (index: number | undefined): Vector3 =>
        new Vector3().fromArray(geometry.vertices, (index ?? 0) * 3);
      const a = corner(geometry.indices[i]);
      const b = corner(geometry.indices[i + 1]);
      const c = corner(geometry.indices[i + 2]);
      if (!localRay.intersectTriangle(a, b, c, false, point)) continue;
      const distance = point.distanceTo(localRay.origin);
      if (distance > 0.02 && distance <= maxDistance) best = Math.min(best, distance);
    }
  }
  return Number.isFinite(best) ? best : null;
}

describe('getRoomMeshTree', () => {
  it('builds at least ten times faster than an octree over the same mesh', () => {
    const { vertices, indices } = gridPatch(65, 65, 15.1, 19.84, 0.004);
    const octreeMs = octreeBuildMs(vertices, indices, 3);
    fastestBuildMs(vertices, indices, 1);
    const treeMs = fastestBuildMs(vertices, indices, 5);
    expect(
      treeMs * 10,
      `tree ${treeMs.toFixed(2)} ms vs octree ${octreeMs.toFixed(1)} ms`,
    ).toBeLessThan(octreeMs);
  }, 60_000);

  it('reuses the tree while the geometry buffers and revision are unchanged', () => {
    const { vertices, indices } = gridPatch(9, 9, 2, 2, 0.01);
    const first = getRoomMeshTree(vertices, indices, 1);
    expect(getRoomMeshTree(vertices, indices, 1)).toBe(first);
    expect(getRoomMeshTree(vertices, indices, 2)).not.toBe(first);
    expect(getRoomMeshTree(new Float32Array(vertices), indices, 1)).not.toBe(first);
  });
});

describe('createRoomMeshRaycast', () => {
  it('returns the closest tracked-mesh hit beyond 2 cm across two meshes', () => {
    const meshes = [
      { geometry: gridPatch(61, 61, 10, 10, 0.01), worldMatrix: new Matrix4() },
      {
        geometry: gridPatch(41, 9, 10, 2.6, 0.004, true),
        worldMatrix: new Matrix4().makeTranslation(0, 0, 4),
      },
    ];
    const roomModel = {
      revision: 1,
      surfaces: meshes.map(({ geometry, worldMatrix }) => meshSurface(geometry, worldMatrix)),
    };
    const raycast = createRoomMeshRaycast(roomModel as unknown as RoomSurfaceModel);
    const random = seededRandom(23);
    for (let i = 0; i < 300; i += 1) {
      const towardWall = i % 6 !== 0;
      const ray = new Ray(
        new Vector3(random() * 10, 0.1 + random() * 2.5, random() * 3),
        new Vector3(random() - 0.5, random() - 0.5, towardWall ? 1 : -1).normalize(),
      );
      const expected = trueDistance(meshes, ray, 20);
      const actual = raycast(ray.origin, ray.direction, 20);
      if (expected === null) expect(actual).toBeNull();
      else expect(actual).toBeCloseTo(expected, 9);
    }
  });

  it('picks up updated mesh geometry once the room revision changes', () => {
    const floor = gridPatch(21, 21, 4, 4, 0);
    const roomModel = { revision: 1, surfaces: [meshSurface(floor, new Matrix4())] };
    const raycast = createRoomMeshRaycast(roomModel as unknown as RoomSurfaceModel);
    const origin = { x: 2, y: 2, z: 2 };
    const down = { x: 0, y: -1, z: 0 };
    expect(raycast(origin, down, 10)).toBeCloseTo(2, 9);

    roomModel.surfaces = [meshSurface(floor, new Matrix4().makeTranslation(0, 0.5, 0))];
    roomModel.revision = 2;
    expect(raycast(origin, down, 10)).toBeCloseTo(1.5, 9);
  });

  it('returns null for a zero-length direction', () => {
    const roomModel = { revision: 1, surfaces: [] };
    const raycast = createRoomMeshRaycast(roomModel as unknown as RoomSurfaceModel);
    expect(raycast({ x: 0, y: 1, z: 0 }, { x: 0, y: 0, z: 0 }, 5)).toBeNull();
  });
});
