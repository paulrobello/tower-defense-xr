import type { Vec3 } from '../core/action-bus.ts';
import { createRoomMeshRaycast } from './mesh-raycast.ts';
import type { RoomSurfaceModel } from './room-scan.ts';

/** How far above a model's base a scanned surface still counts as the floor it stands on. */
export const FLOOR_PROBE_REACH_M = 0.3;
const PROBE_BELOW_M = 0.1;
/** Most a model is raised to meet the scanned floor; anything higher is furniture, not its floor. */
export const MAX_FLOOR_LIFT_M = 0.12;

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
 * Highest scanned surface under a model's footprint, between 0.1 m below and `maxLiftM` above
 * the height it is placed at, or `null` when no tracker mesh lies there. This is the surface the
 * room-mesh occluder draws over anything standing lower. With a smaller `maxLiftM` the probe looks
 * no higher than a model could be raised, so a taller object reaching into the footprint does not
 * hide the floor beneath it.
 */
export function createScannedFloorProbe(roomModel: RoomSurfaceModel) {
  const raycast = createRoomMeshRaycast(roomModel);
  const down = { x: 0, y: -1, z: 0 };
  return (target: FloorProbeTarget, maxLiftM: number = FLOOR_PROBE_REACH_M): number | null => {
    const originY = target.y + maxLiftM;
    let highest: number | null = null;
    for (const [dx, dz] of SAMPLE_OFFSETS) {
      const distance = raycast(
        { x: target.x + dx * target.radius, y: originY, z: target.z + dz * target.radius },
        down,
        maxLiftM + PROBE_BELOW_M,
      );
      if (distance === null) continue;
      const y = originY - distance;
      if (highest === null || y > highest) highest = y;
    }
    return highest === null ? null : Math.round(highest * 1000) / 1000;
  };
}

/**
 * A model's base raised onto a scanned floor that lies above it, by at most `MAX_FLOOR_LIFT_M`.
 * The tracker mesh can sit a few centimetres over the detected plane, and the room-mesh occluder
 * then hides the base of anything left on the plane. `null` leaves the position as placed.
 */
export function raiseToScannedFloor(position: Readonly<Vec3>, meshY: number | null): Vec3 {
  return meshY !== null && meshY > position.y && meshY - position.y <= MAX_FLOOR_LIFT_M
    ? { x: position.x, y: meshY, z: position.z }
    : { x: position.x, y: position.y, z: position.z };
}

/** `raiseToScannedFloor` bound to the room, for a model with the given footprint half-width. */
export function createScannedFloorSettler(roomModel: RoomSurfaceModel, footprintRadius: number) {
  const probe = createScannedFloorProbe(roomModel);
  return (position: Readonly<Vec3>): Vec3 =>
    raiseToScannedFloor(
      position,
      probe(
        { x: position.x, y: position.y, z: position.z, radius: footprintRadius },
        MAX_FLOOR_LIFT_M,
      ),
    );
}
