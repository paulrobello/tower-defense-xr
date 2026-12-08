import { Box3, Matrix4, Ray, Triangle, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createRoomMeshFlightTest, createRoomMeshFloorHeight } from '../src/mr/flight-collision.ts';
import { fastest, gridPatch, octreeBuildMs, seededRandom } from './room-mesh-fixtures.ts';

describe('createRoomMeshFlightTest', () => {
  it('builds at least six times faster than an octree over the same wall', () => {
    const wall = gridPatch(65, 65, 15.1, 2.6, 0.004, true);
    const octreeMs = octreeBuildMs(wall.vertices, wall.indices, 3);
    const samples: number[] = [];
    for (let run = 0; run < 6; run += 1) {
      const started = performance.now();
      createRoomMeshFlightTest([
        { meshVertices: wall.vertices, meshIndices: wall.indices, meshWorldMatrix: new Matrix4() },
      ]);
      samples.push(performance.now() - started);
    }
    const treeMs = fastest(samples.slice(1));
    expect(
      treeMs * 6,
      `tree ${treeMs.toFixed(2)} ms vs octree ${octreeMs.toFixed(1)} ms`,
    ).toBeLessThan(octreeMs);
  }, 60_000);

  it('blocks exactly the spans that cross a steep scanned face', () => {
    const floor = gridPatch(41, 41, 10, 10, 0.01);
    const wall = gridPatch(41, 13, 10, 2.6, 0.004, true);
    const wallMatrix = new Matrix4().makeTranslation(0, 0, 5);
    const blocked = createRoomMeshFlightTest([
      { meshVertices: floor.vertices, meshIndices: floor.indices, meshWorldMatrix: new Matrix4() },
      { meshVertices: wall.vertices, meshIndices: wall.indices, meshWorldMatrix: wallMatrix },
    ]);
    if (!blocked) throw new Error('expected a flight test over the wall mesh');

    const steep: Triangle[] = [];
    const normal = new Vector3();
    const corner = (index: number): Vector3 =>
      new Vector3().fromArray(wall.vertices, index * 3).applyMatrix4(wallMatrix);
    for (let i = 0; i + 2 < wall.indices.length; i += 3) {
      const a = corner(wall.indices[i] as number);
      const b = corner(wall.indices[i + 1] as number);
      const c = corner(wall.indices[i + 2] as number);
      if (Math.abs(Triangle.getNormal(a, b, c, normal).y) < 0.65) steep.push(new Triangle(a, b, c));
    }
    expect(steep.length).toBe(wall.indices.length / 3);

    const random = seededRandom(29);
    const hit = new Vector3();
    for (let i = 0; i < 300; i += 1) {
      const start = new Vector3(random() * 10, random() * 3, 2 + random() * 6);
      const end = start
        .clone()
        .add(new Vector3(random() * 6 - 3, random() * 2 - 1, random() * 6 - 3));
      const ray = new Ray(start, end.clone().sub(start));
      const length = ray.direction.length();
      ray.direction.multiplyScalar(1 / length);
      const expected = steep.some((triangle) => {
        if (!ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, hit)) return false;
        return start.distanceTo(hit) <= length + 1e-6;
      });
      expect(
        blocked({ x: start.x, y: start.y, z: start.z }, { x: end.x, y: end.y, z: end.z }, false),
      ).toBe(expected);
    }
  });
});

describe('createRoomMeshFloorHeight', () => {
  it('follows a raised step in a dense floor mesh', () => {
    const floor = gridPatch(41, 41, 4, 4, 0);
    const step = {
      vertices: new Float32Array([
        1, 0.5, 1, 2, 0.5, 1, 2, 0.5, 2, 1, 0.5, 1, 2, 0.5, 2, 1, 0.5, 2,
      ]),
      indices: new Uint32Array([0, 1, 2, 3, 4, 5]),
    };
    const merged = {
      vertices: new Float32Array([...floor.vertices, ...step.vertices]),
      indices: new Uint32Array([
        ...floor.indices,
        ...Array.from(step.indices, (index) => index + floor.vertices.length / 3),
      ]),
    };
    const floorHeight = createRoomMeshFloorHeight([
      {
        kind: 'floor' as const,
        meshVertices: merged.vertices,
        meshIndices: merged.indices,
        meshWorldMatrix: new Matrix4(),
        bounds: new Box3(new Vector3(0, 0, 0), new Vector3(4, 0.5, 4)),
      },
    ]);
    if (!floorHeight) throw new Error('expected a floor-height probe over the floor mesh');
    expect(floorHeight({ x: 1.5, z: 1.5 }, 0.4)).toBeCloseTo(0.5, 9);
    expect(floorHeight({ x: 3, z: 3 }, 0.4)).toBeCloseTo(0.4, 9);
    expect(floorHeight({ x: 9, z: 9 }, 0.4)).toBeCloseTo(0.4, 9);
  });
});
