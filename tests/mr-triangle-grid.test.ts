import { Box3, Ray, Triangle, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createTriangleGrid } from '../src/mr/triangle-grid.ts';
import { gridPatch, seededRandom } from './room-mesh-fixtures.ts';

function trianglesOf(vertices: Float32Array, indices: Uint32Array): Triangle[] {
  const out: Triangle[] = [];
  const point = (index: number): Vector3 | null =>
    index * 3 + 2 < vertices.length
      ? new Vector3(vertices[index * 3], vertices[index * 3 + 1], vertices[index * 3 + 2])
      : null;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = point(indices[i] as number);
    const b = point(indices[i + 1] as number);
    const c = point(indices[i + 2] as number);
    if (a && b && c) out.push(new Triangle(a, b, c));
  }
  return out;
}

function triangleKey(triangle: Triangle): string {
  return [triangle.a, triangle.b, triangle.c]
    .map((vertex) => `${vertex.x},${vertex.y},${vertex.z}`)
    .join('|');
}

function trueRayHits(triangles: Triangle[], ray: Ray): Set<string> {
  const hits = new Set<string>();
  const point = new Vector3();
  for (const triangle of triangles) {
    if (ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, point)) {
      hits.add(triangleKey(triangle));
    }
  }
  return hits;
}

function trueBoxHits(triangles: Triangle[], box: Box3): Set<string> {
  return new Set(triangles.filter((triangle) => box.intersectsTriangle(triangle)).map(triangleKey));
}

function expectCandidatesContain(truth: Set<string>, results: Triangle[]): void {
  const keys = new Set(results.map(triangleKey));
  for (const key of truth) expect(keys.has(key), `missing triangle ${key}`).toBe(true);
  expect(new Set(results).size, 'no triangle is returned twice').toBe(results.length);
}

describe('triangle grid ray queries', () => {
  it('return every triangle a ray crosses on a noisy 16,200-triangle floor', () => {
    const { vertices, indices } = gridPatch(91, 91, 15.1, 19.84, 0.004);
    const triangles = trianglesOf(vertices, indices);
    const tree = createTriangleGrid(vertices, indices);
    const random = seededRandom(7);
    const rays: Ray[] = [];
    for (let i = 0; i < 400; i += 1) {
      const origin = new Vector3(random() * 20 - 2.5, 0.05 + random() * 2.5, random() * 25 - 2.5);
      const direction = new Vector3(random() - 0.5, -(0.1 + random()), random() - 0.5);
      rays.push(new Ray(origin, i % 5 === 0 ? direction.multiplyScalar(7) : direction));
    }
    for (let i = 0; i < 50; i += 1) {
      rays.push(
        new Ray(new Vector3(random() * 15, -1 - random(), random() * 20), new Vector3(0, 1, 0)),
      );
      rays.push(new Ray(new Vector3(random() * 15, 3, random() * 20), new Vector3(0, -1, 0)));
      rays.push(new Ray(new Vector3(-1, random() * 3, random() * 20), new Vector3(1, 0, 0)));
    }
    rays.push(new Ray(new Vector3(-1, 0.002, 7), new Vector3(1, 0, 0)));
    rays.push(new Ray(new Vector3(-1, 5, 7), new Vector3(1, 0, 0)));
    rays.push(new Ray(new Vector3(16, 1, 10), new Vector3(1, -1, 0)));
    rays.push(new Ray(new Vector3(15.1, 1, 19.84), new Vector3(0, -1, 0)));
    rays.push(new Ray(new Vector3(0, -1, 0), new Vector3(0, -1, 0)));
    rays.push(new Ray(new Vector3(7.55, 0.002, 9.92), new Vector3(1, -1e-4, 0.25).normalize()));
    rays.push(new Ray(new Vector3(7.55, 0.002, 9.92), new Vector3(-0.25, -1e-4, -1).normalize()));
    // The far edge is where the cell index reaches past the last cell and needs clamping.
    const farEdge = Math.max(...vertices.filter((_, axis) => axis % 3 === 2));
    rays.push(new Ray(new Vector3(7.5, 2, farEdge), new Vector3(0, -1, 0)));
    rays.push(new Ray(new Vector3(7.5, 2, farEdge), new Vector3(0, 0, -1)));

    for (const ray of rays) {
      const results: Triangle[] = [];
      tree.getRayTriangles(ray, results);
      expectCandidatesContain(trueRayHits(triangles, ray), results);
    }
  }, 60_000);

  it('return every triangle a ray crosses on a vertical wall', () => {
    const { vertices, indices } = gridPatch(61, 13, 15.1, 2.6, 0.004, true);
    const triangles = trianglesOf(vertices, indices);
    const tree = createTriangleGrid(vertices, indices);
    const random = seededRandom(17);
    for (let i = 0; i < 300; i += 1) {
      const ray = new Ray(
        new Vector3(random() * 15, random() * 2.6, i % 2 === 0 ? 3 : -3),
        new Vector3(random() - 0.5, random() - 0.5, i % 2 === 0 ? -1 : 1),
      );
      const results: Triangle[] = [];
      tree.getRayTriangles(ray, results);
      expectCandidatesContain(trueRayHits(triangles, ray), results);
    }
  });

  it('find a triangle that spans many cells', () => {
    const patch = gridPatch(26, 26, 1, 1, 0);
    const vertices = new Float32Array([...patch.vertices, -10, 1, -10, 10, 1, -10, 0, 1, 10]);
    const indices = new Uint32Array([
      ...patch.indices,
      patch.vertices.length / 3,
      patch.vertices.length / 3 + 1,
      patch.vertices.length / 3 + 2,
    ]);
    const triangles = trianglesOf(vertices, indices);
    const tree = createTriangleGrid(vertices, indices);
    const ray = new Ray(new Vector3(5, 4, 5), new Vector3(0, -1, 0));
    const box = new Box3(new Vector3(4.9, 0.9, 4.9), new Vector3(5.1, 1.1, 5.1));

    const rayResults: Triangle[] = [];
    const boxResults: Triangle[] = [];
    tree.getRayTriangles(ray, rayResults);
    tree.getBoxTriangles(box, boxResults);
    expectCandidatesContain(trueRayHits(triangles, ray), rayResults);
    expectCandidatesContain(trueBoxHits(triangles, box), boxResults);
  });

  it('handle a single-triangle mesh', () => {
    const vertices = new Float32Array([0, 0, 0, 2, 0, 0, 0, 0, 2]);
    const indices = new Uint32Array([0, 1, 2]);
    const triangles = trianglesOf(vertices, indices);
    const tree = createTriangleGrid(vertices, indices);
    const rays = [
      new Ray(new Vector3(0.5, 2, 0.5), new Vector3(0, -1, 0)),
      new Ray(new Vector3(1.9, 2, 1.9), new Vector3(0, -1, 0)),
      new Ray(new Vector3(2, 2, 2), new Vector3(0, -1, 0)),
      new Ray(new Vector3(0, 2, 0), new Vector3(0, -1, 0)),
    ];
    for (const ray of rays) {
      const results: Triangle[] = [];
      tree.getRayTriangles(ray, results);
      expectCandidatesContain(trueRayHits(triangles, ray), results);
    }
  });

  it('skip triangles whose indices address missing vertices', () => {
    const vertices = new Float32Array([0, 0, 0, 2, 0, 0, 0, 0, 2, 2, 0, 2]);
    const indices = new Uint32Array([0, 1, 9, 7, 1, 2, 0, 1, 2]);
    const tree = createTriangleGrid(vertices, indices);
    const results: Triangle[] = [];
    tree.getBoxTriangles(new Box3(new Vector3(-1, -1, -1), new Vector3(3, 1, 3)), results);
    expect(results.map(triangleKey)).toEqual([
      triangleKey(new Triangle(new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(0, 0, 2))),
    ]);
  });

  it('return nothing for a mesh without valid triangles', () => {
    const tree = createTriangleGrid(new Float32Array(9), new Uint32Array([0, 5, 6]));
    const results: Triangle[] = [];
    tree.getRayTriangles(new Ray(new Vector3(0, 1, 0), new Vector3(0, -1, 0)), results);
    tree.getBoxTriangles(new Box3(new Vector3(-1, -1, -1), new Vector3(1, 1, 1)), results);
    expect(results).toEqual([]);
  });

  it('return the same candidates when queries repeat or interleave', () => {
    const { vertices, indices } = gridPatch(41, 41, 6, 6, 0.01);
    const tree = createTriangleGrid(vertices, indices);
    const rays = [
      new Ray(new Vector3(1, 2, 1), new Vector3(0, -1, 0)),
      new Ray(new Vector3(5, 2, 5), new Vector3(-0.2, -1, 0.1)),
    ];
    const box = new Box3(new Vector3(2, -0.1, 2), new Vector3(2.4, 0.1, 2.4));
    const rayKeys = (ray: Ray): string[] => {
      const results: Triangle[] = [];
      tree.getRayTriangles(ray, results);
      return results.map(triangleKey).sort();
    };
    const boxKeys = (): string[] => {
      const results: Triangle[] = [];
      tree.getBoxTriangles(box, results);
      return results.map(triangleKey).sort();
    };
    const first = rays.map(rayKeys);
    const boxFirst = boxKeys();
    for (let repeat = 0; repeat < 3; repeat += 1) {
      expect(boxKeys()).toEqual(boxFirst);
      expect(rays.map(rayKeys)).toEqual(first);
    }
  });
});

describe('triangle grid box queries', () => {
  it('return every triangle a box touches on a noisy 16,200-triangle floor', () => {
    const { vertices, indices } = gridPatch(91, 91, 15.1, 19.84, 0.004);
    const triangles = trianglesOf(vertices, indices);
    const tree = createTriangleGrid(vertices, indices);
    const random = seededRandom(13);
    const boxes: Box3[] = [];
    for (let i = 0; i < 400; i += 1) {
      const min = new Vector3(random() * 16 - 0.5, -0.2 + random() * 0.3, random() * 21 - 0.5);
      boxes.push(
        new Box3(min, min.clone().add(new Vector3(random() * 0.6, random() * 0.1, random() * 0.6))),
      );
    }
    boxes.push(new Box3(new Vector3(7, 0, 9), new Vector3(7, 0, 9)));
    boxes.push(new Box3(new Vector3(15.1, -1, 19.84), new Vector3(15.1, 1, 19.84)));
    const farEdge = Math.max(...vertices.filter((_, axis) => axis % 3 === 2));
    boxes.push(new Box3(new Vector3(7.4, -0.1, farEdge), new Vector3(7.6, 0.1, farEdge)));
    boxes.push(new Box3(new Vector3(-5, -1, -5), new Vector3(-1, 1, -1)));
    boxes.push(new Box3(new Vector3(-100, -100, -100), new Vector3(100, 100, 100)));

    for (const box of boxes) {
      const results: Triangle[] = [];
      tree.getBoxTriangles(box, results);
      expectCandidatesContain(trueBoxHits(triangles, box), results);
    }
  }, 60_000);

  it('return every triangle a box touches on a vertical wall', () => {
    const { vertices, indices } = gridPatch(61, 13, 15.1, 2.6, 0.004, true);
    const triangles = trianglesOf(vertices, indices);
    const tree = createTriangleGrid(vertices, indices);
    const random = seededRandom(19);
    for (let i = 0; i < 300; i += 1) {
      const min = new Vector3(random() * 15, random() * 2.5, -0.2);
      const box = new Box3(min, min.clone().add(new Vector3(0.3, 0.3, 0.4)));
      const results: Triangle[] = [];
      tree.getBoxTriangles(box, results);
      expectCandidatesContain(trueBoxHits(triangles, box), results);
    }
  });
});
