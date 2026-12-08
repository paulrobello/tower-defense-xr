import { Triangle, Vector3 } from 'three';
import { Octree } from 'three/addons/math/Octree.js';

export interface MeshGeometry {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Deterministic triangle-grid patch, flat in XZ or standing in XY when `vertical`. */
export function gridPatch(
  nx: number,
  nz: number,
  width: number,
  depth: number,
  noise: number,
  vertical = false,
): MeshGeometry {
  const random = seededRandom(11);
  const vertices = new Float32Array(nx * nz * 3);
  for (let row = 0; row < nz; row += 1) {
    for (let column = 0; column < nx; column += 1) {
      const offset = (row * nx + column) * 3;
      vertices[offset] = (column / (nx - 1)) * width;
      vertices[offset + 1] = vertical ? (row / (nz - 1)) * depth : random() * noise;
      vertices[offset + 2] = vertical ? random() * noise : (row / (nz - 1)) * depth;
    }
  }
  const indices = new Uint32Array((nx - 1) * (nz - 1) * 6);
  let cursor = 0;
  for (let row = 0; row < nz - 1; row += 1) {
    for (let column = 0; column < nx - 1; column += 1) {
      const a = row * nx + column;
      indices[cursor++] = a;
      indices[cursor++] = a + nx;
      indices[cursor++] = a + 1;
      indices[cursor++] = a + 1;
      indices[cursor++] = a + nx;
      indices[cursor++] = a + nx + 1;
    }
  }
  return { vertices, indices };
}

/** The quickest of several timed runs: the one no other process on the host interrupted. */
export function fastest(values: readonly number[]): number {
  return Math.min(...values);
}

/**
 * Quickest of `runs` builds of a three.js Octree over the mesh. Its superlinear build stalled
 * Quest 3 for about a second per tracker mesh update, so the room-mesh tree is checked against
 * it on the same machine rather than against a wall-clock deadline that differs per host.
 *
 * Both sides are timed by their quickest run. A grid build takes a few milliseconds, and on a
 * loaded host other processes stretch most of its runs a hundredfold, which drags a median far
 * more than it drags the median of a build that takes a second.
 */
export function octreeBuildMs(vertices: Float32Array, indices: Uint32Array, runs: number): number {
  const samples: number[] = [];
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    const tree = new Octree();
    for (let i = 0; i + 2 < indices.length; i += 3) {
      tree.addTriangle(
        new Triangle(
          new Vector3().fromArray(vertices, indices[i] * 3),
          new Vector3().fromArray(vertices, indices[i + 1] * 3),
          new Vector3().fromArray(vertices, indices[i + 2] * 3),
        ),
      );
    }
    tree.build();
    samples.push(performance.now() - started);
  }
  return fastest(samples);
}
