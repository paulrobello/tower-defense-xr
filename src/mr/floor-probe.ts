import { createRoomMeshRaycast } from './mesh-raycast.ts';
import type { RoomSurfaceModel } from './room-scan.ts';

/** How far above a model's base a scanned surface still counts as the floor it stands on. */
export const FLOOR_PROBE_REACH_M = 0.3;
const PROBE_BELOW_M = 0.1;

const SAMPLE_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export interface FloorProbeTarget {
  readonly x: number;
  /** Height the model is placed at. */
  readonly y: number;
  readonly z: number;
  /** Half the footprint width. Samples are taken at the centre and on a ring of this radius. */
  readonly radius: number;
}

/**
 * Highest scanned surface under a model's footprint, between 0.1 m below and 0.3 m above the
 * height it is placed at, or `null` when no tracker mesh lies there. This is the surface the
 * room-mesh occluder draws over anything standing lower.
 */
export function createScannedFloorProbe(roomModel: RoomSurfaceModel) {
  const raycast = createRoomMeshRaycast(roomModel);
  const down = { x: 0, y: -1, z: 0 };
  return (target: FloorProbeTarget): number | null => {
    const originY = target.y + FLOOR_PROBE_REACH_M;
    let highest: number | null = null;
    for (const [dx, dz] of SAMPLE_OFFSETS) {
      const distance = raycast(
        { x: target.x + dx * target.radius, y: originY, z: target.z + dz * target.radius },
        down,
        FLOOR_PROBE_REACH_M + PROBE_BELOW_M,
      );
      if (distance === null) continue;
      const y = originY - distance;
      if (highest === null || y > highest) highest = y;
    }
    return highest === null ? null : Math.round(highest * 1000) / 1000;
  };
}
