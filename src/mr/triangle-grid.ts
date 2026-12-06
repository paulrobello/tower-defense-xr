import { type Box3, type Ray, Triangle, Vector3 } from 'three';

/** Candidate-triangle queries over one tracked room mesh. */
export interface RoomMeshTree {
  /** Appends each triangle whose bounds overlap `box`, at most once. */
  getBoxTriangles(box: Box3, result: Triangle[]): void;
  /** Appends each triangle whose bounds the forward part of `ray` crosses, at most once. */
  getRayTriangles(ray: Ray, result: Triangle[]): void;
}

const MAX_CELLS_PER_AXIS = 48;
// A triangle wider than this many cells is checked on every query instead of being binned.
const MAX_BINNED_CELL_SPAN = 3;
const PARALLEL_DIRECTION_EPSILON = 1e-12;

const EMPTY: RoomMeshTree = {
  getBoxTriangles: () => undefined,
  getRayTriangles: () => undefined,
};

/** Ray parameter range inside the last slab test that returned true. */
const slab = { enter: 0, exit: Number.POSITIVE_INFINITY };

function enterAxis(origin: number, direction: number, minimum: number, maximum: number): boolean {
  if (Math.abs(direction) < PARALLEL_DIRECTION_EPSILON) {
    return origin >= minimum && origin <= maximum;
  }
  let near = (minimum - origin) / direction;
  let far = (maximum - origin) / direction;
  if (near > far) {
    const swap = near;
    near = far;
    far = swap;
  }
  slab.enter = Math.max(slab.enter, near);
  slab.exit = Math.min(slab.exit, far);
  return slab.enter <= slab.exit;
}

/** True when the forward ray reaches the box; leaves the inside range in `slab`. */
function rayReachesBox(
  ray: Ray,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): boolean {
  slab.enter = 0;
  slab.exit = Number.POSITIVE_INFINITY;
  return (
    enterAxis(ray.origin.x, ray.direction.x, minX, maxX) &&
    enterAxis(ray.origin.y, ray.direction.y, minY, maxY) &&
    enterAxis(ray.origin.z, ray.direction.z, minZ, maxZ)
  );
}

/**
 * Uniform grid over one mesh's triangles. Building is linear in the triangle count, so a
 * tracker geometry update costs a few milliseconds instead of the seconds an octree took.
 */
export function createTriangleGrid(vertices: Float32Array, indices: Uint32Array): RoomMeshTree {
  const vertexCount = Math.floor(vertices.length / 3);
  const kept: number[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    if (indices[i] < vertexCount && indices[i + 1] < vertexCount && indices[i + 2] < vertexCount) {
      kept.push(indices[i], indices[i + 1], indices[i + 2]);
    }
  }
  const triangleCount = kept.length / 3;
  if (triangleCount === 0) return EMPTY;

  const corner = (vertex: number): Vector3 =>
    new Vector3(vertices[vertex * 3], vertices[vertex * 3 + 1], vertices[vertex * 3 + 2]);
  const triangles = new Array<Triangle>(triangleCount);
  const lower = new Float32Array(triangleCount * 3);
  const upper = new Float32Array(triangleCount * 3);
  for (let index = 0; index < triangleCount; index += 1) {
    const triangle = new Triangle(
      corner(kept[index * 3]),
      corner(kept[index * 3 + 1]),
      corner(kept[index * 3 + 2]),
    );
    triangles[index] = triangle;
    for (let axis = 0; axis < 3; axis += 1) {
      lower[index * 3 + axis] = Math.min(
        triangle.a.getComponent(axis),
        triangle.b.getComponent(axis),
        triangle.c.getComponent(axis),
      );
      upper[index * 3 + axis] = Math.max(
        triangle.a.getComponent(axis),
        triangle.b.getComponent(axis),
        triangle.c.getComponent(axis),
      );
    }
  }

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let index = 0; index < triangleCount; index += 1) {
    minX = Math.min(minX, lower[index * 3]);
    minY = Math.min(minY, lower[index * 3 + 1]);
    minZ = Math.min(minZ, lower[index * 3 + 2]);
    maxX = Math.max(maxX, upper[index * 3]);
    maxY = Math.max(maxY, upper[index * 3 + 1]);
    maxZ = Math.max(maxZ, upper[index * 3 + 2]);
  }

  const cellsPerAxis = Math.min(
    MAX_CELLS_PER_AXIS,
    Math.max(1, Math.ceil(Math.cbrt(triangleCount))),
  );
  const cellSize = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-6) / cellsPerAxis;
  const originX = minX;
  const originY = minY;
  const originZ = minZ;
  const countX = Math.max(1, Math.min(cellsPerAxis, Math.ceil((maxX - minX) / cellSize)));
  const countY = Math.max(1, Math.min(cellsPerAxis, Math.ceil((maxY - minY) / cellSize)));
  const countZ = Math.max(1, Math.min(cellsPerAxis, Math.ceil((maxZ - minZ) / cellSize)));
  const cellOf = (value: number, origin: number, count: number): number => {
    const cell = Math.floor((value - origin) / cellSize);
    return Math.min(count - 1, Math.max(0, cell));
  };

  // Cell ranges are [x0, x1, y0, y1, z0, z1] per triangle.
  const ranges = new Int32Array(triangleCount * 6);
  const unsorted: number[] = [];
  const fitsInCells = (index: number): boolean =>
    ranges[index * 6 + 1] - ranges[index * 6] < MAX_BINNED_CELL_SPAN &&
    ranges[index * 6 + 3] - ranges[index * 6 + 2] < MAX_BINNED_CELL_SPAN &&
    ranges[index * 6 + 5] - ranges[index * 6 + 4] < MAX_BINNED_CELL_SPAN;
  for (let index = 0; index < triangleCount; index += 1) {
    ranges[index * 6] = cellOf(lower[index * 3], originX, countX);
    ranges[index * 6 + 1] = cellOf(upper[index * 3], originX, countX);
    ranges[index * 6 + 2] = cellOf(lower[index * 3 + 1], originY, countY);
    ranges[index * 6 + 3] = cellOf(upper[index * 3 + 1], originY, countY);
    ranges[index * 6 + 4] = cellOf(lower[index * 3 + 2], originZ, countZ);
    ranges[index * 6 + 5] = cellOf(upper[index * 3 + 2], originZ, countZ);
    if (!fitsInCells(index)) unsorted.push(index);
  }

  // Counting sort: every binned triangle is listed in each cell its bounds touch.
  const cellCount = countX * countY * countZ;
  const starts = new Int32Array(cellCount + 1);
  for (let index = 0; index < triangleCount; index += 1) {
    if (!fitsInCells(index)) continue;
    for (let z = ranges[index * 6 + 4]; z <= ranges[index * 6 + 5]; z += 1) {
      for (let y = ranges[index * 6 + 2]; y <= ranges[index * 6 + 3]; y += 1) {
        const row = (z * countY + y) * countX;
        for (let x = ranges[index * 6]; x <= ranges[index * 6 + 1]; x += 1) {
          starts[row + x + 1] += 1;
        }
      }
    }
  }
  for (let cell = 0; cell < cellCount; cell += 1) starts[cell + 1] += starts[cell];
  const entries = new Int32Array(starts[cellCount]);
  const cursor = starts.slice(0, cellCount);
  for (let index = 0; index < triangleCount; index += 1) {
    if (!fitsInCells(index)) continue;
    for (let z = ranges[index * 6 + 4]; z <= ranges[index * 6 + 5]; z += 1) {
      for (let y = ranges[index * 6 + 2]; y <= ranges[index * 6 + 3]; y += 1) {
        const row = (z * countY + y) * countX;
        for (let x = ranges[index * 6]; x <= ranges[index * 6 + 1]; x += 1) {
          entries[cursor[row + x]] = index;
          cursor[row + x] += 1;
        }
      }
    }
  }

  // One stamp per query marks the triangles already returned, so shared cells do not repeat.
  const stamps = new Uint32Array(triangleCount);
  let stamp = 0;
  const beginQuery = (): number => {
    stamp = (stamp + 1) >>> 0;
    if (stamp === 0) {
      stamps.fill(0);
      stamp = 1;
    }
    return stamp;
  };
  const overlapsBox = (index: number, box: Box3): boolean =>
    upper[index * 3] >= box.min.x &&
    lower[index * 3] <= box.max.x &&
    upper[index * 3 + 1] >= box.min.y &&
    lower[index * 3 + 1] <= box.max.y &&
    upper[index * 3 + 2] >= box.min.z &&
    lower[index * 3 + 2] <= box.max.z;

  return {
    getBoxTriangles(box, result) {
      if (
        box.max.x < minX ||
        box.min.x > maxX ||
        box.max.y < minY ||
        box.min.y > maxY ||
        box.max.z < minZ ||
        box.min.z > maxZ
      ) {
        return;
      }
      const x0 = cellOf(box.min.x, originX, countX);
      const x1 = cellOf(box.max.x, originX, countX);
      const y0 = cellOf(box.min.y, originY, countY);
      const y1 = cellOf(box.max.y, originY, countY);
      const z0 = cellOf(box.min.z, originZ, countZ);
      const z1 = cellOf(box.max.z, originZ, countZ);
      const query = beginQuery();
      for (let z = z0; z <= z1; z += 1) {
        for (let y = y0; y <= y1; y += 1) {
          const row = (z * countY + y) * countX;
          for (let x = x0; x <= x1; x += 1) {
            const cell = row + x;
            for (let i = starts[cell]; i < starts[cell + 1]; i += 1) {
              const index = entries[i];
              if (stamps[index] === query) continue;
              stamps[index] = query;
              if (overlapsBox(index, box)) result.push(triangles[index]);
            }
          }
        }
      }
      for (const index of unsorted) {
        if (stamps[index] !== query && overlapsBox(index, box)) {
          stamps[index] = query;
          result.push(triangles[index]);
        }
      }
    },

    getRayTriangles(ray, result) {
      if (!rayReachesBox(ray, minX, minY, minZ, maxX, maxY, maxZ)) return;
      // Per-triangle tests below reuse `slab`, so keep the grid's own range first.
      const gridEnter = slab.enter;
      const gridExit = slab.exit;
      const query = beginQuery();
      for (const index of unsorted) {
        if (
          stamps[index] !== query &&
          rayReachesBox(
            ray,
            lower[index * 3],
            lower[index * 3 + 1],
            lower[index * 3 + 2],
            upper[index * 3],
            upper[index * 3 + 1],
            upper[index * 3 + 2],
          )
        ) {
          stamps[index] = query;
          result.push(triangles[index]);
        }
      }

      // Walk the cells along the ray from where it enters the grid to where it leaves.
      let x = cellOf(ray.origin.x + ray.direction.x * gridEnter, originX, countX);
      let y = cellOf(ray.origin.y + ray.direction.y * gridEnter, originY, countY);
      let z = cellOf(ray.origin.z + ray.direction.z * gridEnter, originZ, countZ);
      const stepX = ray.direction.x > 0 ? 1 : -1;
      const stepY = ray.direction.y > 0 ? 1 : -1;
      const stepZ = ray.direction.z > 0 ? 1 : -1;
      const parallelX = Math.abs(ray.direction.x) < PARALLEL_DIRECTION_EPSILON;
      const parallelY = Math.abs(ray.direction.y) < PARALLEL_DIRECTION_EPSILON;
      const parallelZ = Math.abs(ray.direction.z) < PARALLEL_DIRECTION_EPSILON;
      const deltaX = parallelX ? Number.POSITIVE_INFINITY : cellSize / Math.abs(ray.direction.x);
      const deltaY = parallelY ? Number.POSITIVE_INFINITY : cellSize / Math.abs(ray.direction.y);
      const deltaZ = parallelZ ? Number.POSITIVE_INFINITY : cellSize / Math.abs(ray.direction.z);
      let nextX = parallelX
        ? Number.POSITIVE_INFINITY
        : ((stepX > 0 ? x + 1 : x) * cellSize + originX - ray.origin.x) / ray.direction.x;
      let nextY = parallelY
        ? Number.POSITIVE_INFINITY
        : ((stepY > 0 ? y + 1 : y) * cellSize + originY - ray.origin.y) / ray.direction.y;
      let nextZ = parallelZ
        ? Number.POSITIVE_INFINITY
        : ((stepZ > 0 ? z + 1 : z) * cellSize + originZ - ray.origin.z) / ray.direction.z;
      // The ray can cross at most one boundary per cell line, which bounds the walk.
      const maxSteps = countX + countY + countZ;
      for (let step = 0; step <= maxSteps; step += 1) {
        const cell = (z * countY + y) * countX + x;
        for (let i = starts[cell]; i < starts[cell + 1]; i += 1) {
          const index = entries[i];
          if (stamps[index] === query) continue;
          stamps[index] = query;
          if (
            rayReachesBox(
              ray,
              lower[index * 3],
              lower[index * 3 + 1],
              lower[index * 3 + 2],
              upper[index * 3],
              upper[index * 3 + 1],
              upper[index * 3 + 2],
            )
          ) {
            result.push(triangles[index]);
          }
        }
        if (nextX <= nextY) {
          if (nextX <= nextZ) {
            if (nextX > gridExit) break;
            x += stepX;
            nextX += deltaX;
          } else {
            if (nextZ > gridExit) break;
            z += stepZ;
            nextZ += deltaZ;
          }
        } else if (nextY <= nextZ) {
          if (nextY > gridExit) break;
          y += stepY;
          nextY += deltaY;
        } else {
          if (nextZ > gridExit) break;
          z += stepZ;
          nextZ += deltaZ;
        }
      }
    },
  };
}
