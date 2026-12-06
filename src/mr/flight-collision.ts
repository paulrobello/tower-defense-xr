import { Box3, Ray, Triangle, Vector3 } from 'three';
import type { AerialSpanBlocked, RoomMeshFloorHeight } from '../nav/graph.ts';
import type { RoomSurface } from './room-scan.ts';
import { createTriangleGrid, type RoomMeshTree } from './triangle-grid.ts';

const PORTAL_EXIT_TOLERANCE_M = 0.015;
const FLOOR_SCAN_TOLERANCE_M = 0.18;

type MeshSurface = Pick<RoomSurface, 'meshVertices' | 'meshIndices' | 'meshWorldMatrix'>;

function buildRoomMeshTree(
  surfaces: readonly MeshSurface[],
  acceptTriangle: (normal: Vector3, a: Vector3, b: Vector3, c: Vector3) => boolean,
): RoomMeshTree | undefined {
  const corners: number[] = [];
  const normal = new Vector3();
  for (const surface of surfaces) {
    const { meshVertices, meshIndices, meshWorldMatrix } = surface;
    if (!meshVertices || !meshIndices || !meshWorldMatrix) continue;
    const vertices = Array.from({ length: Math.floor(meshVertices.length / 3) }, (_, index) =>
      new Vector3().fromArray(meshVertices, index * 3).applyMatrix4(meshWorldMatrix),
    );
    for (let i = 0; i + 2 < meshIndices.length; i += 3) {
      const a = vertices[meshIndices[i] as number];
      const b = vertices[meshIndices[i + 1] as number];
      const c = vertices[meshIndices[i + 2] as number];
      if (!a || !b || !c) continue;
      Triangle.getNormal(a, b, c, normal);
      if (normal.lengthSq() === 0 || !acceptTriangle(normal, a, b, c)) continue;
      corners.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
  }
  if (corners.length === 0) return undefined;
  const vertexCount = corners.length / 3;
  return createTriangleGrid(
    new Float32Array(corners),
    Uint32Array.from({ length: vertexCount }, (_, index) => index),
  );
}

/** Tests flight spans against the steep faces of scanned meshes, including unlabeled room meshes. */
export function createRoomMeshFlightTest(
  surfaces: readonly MeshSurface[],
): AerialSpanBlocked | undefined {
  const tree = buildRoomMeshTree(surfaces, (normal) => Math.abs(normal.y) < 0.65);
  if (!tree) return undefined;

  const ray = new Ray();
  const endpoint = new Vector3();
  const hit = new Vector3();
  const bounds = new Box3();
  const candidates: Triangle[] = [];
  return (start, end, leavingPortal) => {
    ray.origin.set(start.x, start.y, start.z);
    endpoint.set(end.x, end.y, end.z);
    ray.direction.subVectors(endpoint, ray.origin);
    const length = ray.direction.length();
    const tolerance = leavingPortal ? PORTAL_EXIT_TOLERANCE_M : 0;
    if (length <= tolerance + 1e-6) return false;
    ray.direction.multiplyScalar(1 / length);

    bounds.min.copy(ray.origin).min(endpoint);
    bounds.max.copy(ray.origin).max(endpoint);
    candidates.length = 0;
    tree.getBoxTriangles(bounds, candidates);
    return candidates.some((triangle) => {
      if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, hit)) return false;
      const distance = ray.origin.distanceTo(hit);
      return distance >= tolerance && distance <= length + 1e-6;
    });
  };
}

/** Finds nearby floor triangles in the same raw mesh coordinates used for occlusion. */
export function createRoomMeshFloorHeight(
  surfaces: readonly (MeshSurface &
    Pick<RoomSurface, 'kind'> &
    Partial<Pick<RoomSurface, 'bounds'>>)[],
): RoomMeshFloorHeight | undefined {
  const floorMeshes = surfaces.filter(({ kind }) => kind === 'floor' || kind === 'other');
  let minFloorY = 0;
  let maxFloorY = 0;
  for (const { kind, bounds } of floorMeshes) {
    if (kind !== 'floor' || !bounds) continue;
    minFloorY = Math.min(minFloorY, bounds.min.y);
    maxFloorY = Math.max(maxFloorY, bounds.max.y);
  }
  const tree = buildRoomMeshTree(
    floorMeshes,
    (normal, a, b, c) =>
      Math.abs(normal.y) >= 0.85 &&
      Math.max(a.y, b.y, c.y) >= minFloorY &&
      Math.min(a.y, b.y, c.y) <= maxFloorY + FLOOR_SCAN_TOLERANCE_M,
  );
  if (!tree) return undefined;

  const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
  const bounds = new Box3();
  const hit = new Vector3();
  const candidates: Triangle[] = [];
  return ({ x, z }, planeY) => {
    // A short probe keeps raised furniture in unlabeled room meshes out of the floor route.
    ray.origin.set(x, planeY + FLOOR_SCAN_TOLERANCE_M, z);
    bounds.max.copy(ray.origin);
    bounds.min.set(x, planeY, z);
    candidates.length = 0;
    tree.getBoxTriangles(bounds, candidates);

    let floorY = planeY;
    for (const triangle of candidates) {
      if (ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, hit)) {
        floorY = Math.max(floorY, hit.y);
      }
    }
    return floorY;
  };
}
