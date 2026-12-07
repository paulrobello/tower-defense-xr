import { Box3, Matrix4, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  createScannedFloorProbe,
  createScannedFloorSettler,
  MAX_FLOOR_LIFT_M,
  raiseToScannedFloor,
} from '../src/mr/floor-probe.ts';
import type { RoomSurface, RoomSurfaceModel } from '../src/mr/room-scan.ts';
import { gridPatch, type MeshGeometry } from './room-mesh-fixtures.ts';

function meshSurface(geometry: MeshGeometry, worldMatrix: Matrix4): RoomSurface {
  const bounds = new Box3();
  const position = new Vector3();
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

/** A flat 4 m by 4 m tracker patch centred on the origin at `height`. */
function floorAt(height: number): RoomSurface {
  return meshSurface(gridPatch(8, 8, 4, 4, 0), new Matrix4().makeTranslation(-2, height, -2));
}

function room(surfaces: readonly RoomSurface[]): RoomSurfaceModel {
  return { revision: 1, surfaces } as unknown as RoomSurfaceModel;
}

describe('createScannedFloorProbe', () => {
  const stand = { x: 0, y: 0, z: 0, radius: 0.22 };

  it('reports the scanned floor when it sits above the height the model is placed at', () => {
    expect(createScannedFloorProbe(room([floorAt(0.04)]))(stand)).toBe(0.04);
  });

  it('reports the scanned floor when it sits below the height the model is placed at', () => {
    expect(createScannedFloorProbe(room([floorAt(-0.03)]))(stand)).toBe(-0.03);
  });

  it('reports the highest surface under the footprint', () => {
    const raised = meshSurface(
      gridPatch(4, 4, 1, 1, 0),
      new Matrix4().makeTranslation(-0.5, 0.07, -0.5),
    );

    expect(createScannedFloorProbe(room([floorAt(0.02), raised]))(stand)).toBe(0.07);
  });

  it('returns null when no tracker mesh lies within reach under the model', () => {
    expect(createScannedFloorProbe(room([floorAt(0.6)]))(stand)).toBeNull();
    expect(createScannedFloorProbe(room([]))(stand)).toBeNull();
  });

  it('follows the tracked floor when the room revision changes', () => {
    const model = room([floorAt(0.04)]);
    const probe = createScannedFloorProbe(model);
    expect(probe(stand)).toBe(0.04);

    (model as { surfaces: readonly RoomSurface[] }).surfaces = [floorAt(-0.02)];
    (model as { revision: number }).revision = 2;

    expect(probe(stand)).toBe(-0.02);
  });
});

describe('raiseToScannedFloor', () => {
  // Heights recorded on Quest 3: the detected floor plane lay 4.3 cm under the scanned floor.
  const coreOnPlane = { x: 0.3, y: -0.097, z: -1.2 };

  it('raises a base that lies under the scanned floor onto it', () => {
    expect(raiseToScannedFloor(coreOnPlane, -0.054)).toEqual({ x: 0.3, y: -0.054, z: -1.2 });
  });

  it('leaves a base that already sits on or above the scanned floor', () => {
    expect(raiseToScannedFloor(coreOnPlane, -0.097)).toEqual(coreOnPlane);
    expect(raiseToScannedFloor(coreOnPlane, -0.2)).toEqual(coreOnPlane);
    expect(raiseToScannedFloor(coreOnPlane, null)).toEqual(coreOnPlane);
  });

  it('leaves a base alone when what lies above it is too high to be its floor', () => {
    expect(raiseToScannedFloor(coreOnPlane, coreOnPlane.y + MAX_FLOOR_LIFT_M + 0.01)).toEqual(
      coreOnPlane,
    );
  });
});

describe('createScannedFloorSettler', () => {
  it('stands a model placed 4.3 cm under the scanned floor on the scanned floor', () => {
    const settle = createScannedFloorSettler(room([floorAt(-0.054)]), 0.22);

    expect(settle({ x: 0.3, y: -0.097, z: -0.4 })).toEqual({ x: 0.3, y: -0.054, z: -0.4 });
  });

  it('leaves a model where it was placed when the room has no tracker mesh', () => {
    const settle = createScannedFloorSettler(room([]), 0.05);

    expect(settle({ x: 0, y: -0.092, z: -1 })).toEqual({ x: 0, y: -0.092, z: -1 });
  });

  it('stands on the floor beside a taller object that reaches into the footprint', () => {
    const shoe = meshSurface(
      gridPatch(4, 4, 0.03, 0.03, 0),
      new Matrix4().makeTranslation(0.05, 0.06, 0),
    );
    const settle = createScannedFloorSettler(room([floorAt(-0.054), shoe]), 0.05);

    expect(settle({ x: 0, y: -0.097, z: 0 })).toEqual({ x: 0, y: -0.054, z: 0 });
  });
});
