import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { createWorldLock, ORIGIN_SHIFT, originShift, poseDistance } from '../src/xr/world-lock.ts';

interface RigidLike {
  readonly position: { x: number; y: number; z: number };
  readonly orientation: { x: number; y: number; z: number; w: number };
}

interface FakeSpace {
  readonly id: string;
  /** Pose of the space in the physical world. */
  readonly world: THREE.Matrix4;
}

/** happy-dom has no WebXR, so the one platform class the lock builds is provided here. */
class FakeXRRigidTransform {
  readonly position: RigidLike['position'];
  readonly orientation: RigidLike['orientation'];

  constructor(position: RigidLike['position'], orientation?: RigidLike['orientation']) {
    this.position = position;
    this.orientation = orientation ?? { x: 0, y: 0, z: 0, w: 1 };
  }
}

vi.stubGlobal('XRRigidTransform', FakeXRRigidTransform);

const identity = new THREE.Matrix4();
const yaw = (degrees: number): THREE.Quaternion =>
  new THREE.Quaternion().setFromAxisAngle(
    new THREE.Vector3(0, 1, 0),
    THREE.MathUtils.degToRad(degrees),
  );
const placed = (x: number, y: number, z: number, turn = 0): THREE.Matrix4 =>
  new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), yaw(turn), new THREE.Vector3(1, 1, 1));
const close = (a: number, b: number, tolerance = 1e-5): void =>
  expect(Math.abs(a - b)).toBeLessThan(tolerance);

function toRigid(matrix: THREE.Matrix4): RigidLike {
  const position = new THREE.Vector3();
  const orientation = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  matrix.decompose(position, orientation, scale);
  return {
    position: { x: position.x, y: position.y, z: position.z },
    orientation: { x: orientation.x, y: orientation.y, z: orientation.z, w: orientation.w },
  };
}

function toMatrix(rigid: RigidLike): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(rigid.position.x, rigid.position.y, rigid.position.z),
    new THREE.Quaternion(
      rigid.orientation.x,
      rigid.orientation.y,
      rigid.orientation.z,
      rigid.orientation.w,
    ),
    new THREE.Vector3(1, 1, 1),
  );
}

/** A physical move of the reference origin by `turn` degrees about Y and `x, y, z` metres. */
function recentered(
  matrix: THREE.Matrix4,
  x: number,
  y: number,
  z: number,
  turn: number,
): THREE.Matrix4 {
  const move = placed(x, y, z, turn);
  return move.clone().invert().multiply(matrix);
}

class FakeReferenceSpace extends EventTarget {
  readonly offsets: RigidLike[] = [];
  readonly parent: FakeReferenceSpace | null;
  readonly ownOffset: THREE.Matrix4;

  constructor(parent: FakeReferenceSpace | null = null, ownOffset?: THREE.Matrix4) {
    super();
    this.parent = parent;
    this.ownOffset = ownOffset ?? identity.clone();
  }

  getOffsetReferenceSpace(offset: RigidLike): FakeReferenceSpace {
    this.offsets.push(offset);
    return new FakeReferenceSpace(this, toMatrix(offset));
  }

  /** Reference space to physical world. The base space follows the headset's origin. */
  spaceToWorld(origin: THREE.Matrix4): THREE.Matrix4 {
    return this.parent ? this.parent.spaceToWorld(origin).multiply(this.ownOffset) : origin.clone();
  }
}

function makeFrame(probes: FakeSpace[], session: { origin: THREE.Matrix4 }) {
  const getPose = vi.fn((space: FakeSpace, reference: FakeReferenceSpace) => ({
    transform: toRigid(reference.spaceToWorld(session.origin).invert().multiply(space.world)),
  }));
  const frame = {
    getPose,
    worldInformation: { planes: new Set(probes.map((p) => ({ planeSpace: p }))) },
  };
  return { frame, getPose };
}

describe('origin shift between two readings of one world-locked space', () => {
  it('is the identity for equal readings', () => {
    const reading = toRigid(placed(1, 0.2, -2, 35));
    const shift = originShift(reading, reading);
    close(shift.position.x, 0);
    close(shift.position.y, 0);
    close(shift.position.z, 0);
    close(Math.abs(shift.orientation.w), 1, 1e-6);
  });

  it('is the translation when the origin moved sideways', () => {
    const before = toRigid(placed(1, 0, -2));
    const now = toRigid(placed(-0.5, 0, -1.2));
    const shift = originShift(before, now);
    close(shift.position.x, -1.5);
    close(shift.position.y, 0);
    close(shift.position.z, 0.8);
    close(Math.abs(shift.orientation.w), 1, 1e-6);
  });

  it('undoes a recenter that turned and moved the origin', () => {
    // The probe keeps its physical place. A headset recenter moves the origin 0.8 m sideways and
    // 35 degrees around, so the probe reads at a new pose in the headset's reference space.
    const probe = placed(0.8, 1.4, -2.6, 70);
    const before = toRigid(probe);
    const now = toRigid(recentered(probe, 0.8, 0, -0.4, 35));
    const shift = originShift(before, now);

    // Read through an offset reference space, the probe is where it was.
    const offset = toMatrix(shift).invert().multiply(toMatrix(now));
    const restored = toRigid(offset);
    close(restored.position.x, before.position.x);
    close(restored.position.y, before.position.y);
    close(restored.position.z, before.position.z);
    close(restored.orientation.x, before.orientation.x);
    close(restored.orientation.y, before.orientation.y);
    close(restored.orientation.z, before.orientation.z);
    close(restored.orientation.w, before.orientation.w);
  });
});

describe('pose distance', () => {
  it('measures translation in metres and rotation in radians', () => {
    const before = toRigid(placed(0, 0, 0));
    const now = toRigid(placed(0, 3, 4, 90));
    const distance = poseDistance(before, now);
    close(distance.translationM, 5);
    close(distance.rotationRad, Math.PI / 2);
  });

  it('reports a pure turn as no translation', () => {
    const distance = poseDistance(toRigid(placed(2, 1, 3)), toRigid(placed(2, 1, 3, 12)));
    close(distance.translationM, 0);
    close(distance.rotationRad, THREE.MathUtils.degToRad(12));
  });
});

describe('world lock', () => {
  it('reads the tracked planes and holds the reference space while the origin stays', () => {
    const session = { origin: identity.clone() };
    const plane: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const { frame, getPose } = makeFrame([plane], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();

    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(getPose).toHaveBeenCalledTimes(2);
    expect(reference.offsets).toHaveLength(0);
  });

  it('rebases the reference space when a lone tracked plane moves with the origin', () => {
    const session = { origin: identity.clone() };
    const plane: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3, 10) };
    const { frame } = makeFrame([plane], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);

    session.origin = placed(0.8, 0, -0.4, 35);
    const rebased = lock.reconcile(
      frame as unknown as XRFrame,
      reference as unknown as XRReferenceSpace,
    );

    expect(rebased).not.toBeNull();
    expect(reference.offsets).toHaveLength(1);
    // The next frame reads the plane at its old pose through the rebased space.
    const [offset] = reference.offsets;
    const rebasedSpace = new FakeReferenceSpace(reference, toMatrix(offset));
    const reading = rebasedSpace.spaceToWorld(session.origin).invert().multiply(plane.world);
    const restored = toRigid(reading);
    close(restored.position.x, 2);
    close(restored.position.y, 1.2);
    close(restored.position.z, -3);
    close(restored.orientation.y, yaw(10).y);
    close(restored.orientation.w, yaw(10).w);
  });

  it('ignores one plane that moves while the others hold, as a redetected plane does', () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const floor: FakeSpace = { id: 'floor', world: placed(0, 0, 0) };
    const { frame } = makeFrame([wall, floor], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);

    wall.world.multiply(new THREE.Matrix4().makeTranslation(0.4, 0, 0));
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(reference.offsets).toHaveLength(0);
  });

  it('rebases when every tracked plane moves by the same amount', () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const floor: FakeSpace = { id: 'floor', world: placed(0, 0, 0) };
    const { frame } = makeFrame([wall, floor], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);

    session.origin = placed(-1.1, 0.25, 0.3, -80);
    const rebased = lock.reconcile(
      frame as unknown as XRFrame,
      reference as unknown as XRReferenceSpace,
    );
    expect(rebased).not.toBeNull();
    expect(reference.offsets).toHaveLength(1);
  });

  it(`ignores tracking drift under ${ORIGIN_SHIFT.translationM} m and ${THREE.MathUtils.radToDeg(ORIGIN_SHIFT.rotationRad)} degrees`, () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const floor: FakeSpace = { id: 'floor', world: placed(0, 0, 0) };
    const { frame } = makeFrame([wall, floor], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);

    session.origin = placed(0.012, -0.004, 0.008, 0.6);
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(reference.offsets).toHaveLength(0);
  });

  it('forgets a plane that left the scan instead of comparing a newcomer against it', () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    let { frame } = makeFrame([wall], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);

    const ceiling: FakeSpace = { id: 'ceiling', world: placed(4, 2.6, 1, 90) };
    ({ frame } = makeFrame([ceiling], session));
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(reference.offsets).toHaveLength(0);
  });

  it('rebases again on a second recenter, through the already rebased space', () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const { frame } = makeFrame([wall], session);
    const base = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, base as unknown as XRReferenceSpace);

    session.origin = placed(0.8, 0, -0.4, 35);
    const first = lock.reconcile(frame as unknown as XRFrame, base as unknown as XRReferenceSpace);
    expect(first).not.toBeNull();

    // Poses now read through the rebased space and are stable again.
    expect(
      lock.reconcile(frame as unknown as XRFrame, first as unknown as XRReferenceSpace),
    ).toBeNull();
    expect((first as unknown as FakeReferenceSpace).offsets).toHaveLength(0);

    // A second recenter moves the headset origin on from where the rebased frame sits.
    session.origin = placed(-0.6, 0.1, 1.5, -40);
    const second = lock.reconcile(
      frame as unknown as XRFrame,
      first as unknown as XRReferenceSpace,
    );
    expect(second).not.toBeNull();
    expect((first as unknown as FakeReferenceSpace).offsets).toHaveLength(1);
  });

  it('reads an anchor at the origin beside the planes', () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const anchorSpace: FakeSpace = { id: 'origin-anchor', world: identity.clone() };
    const { frame, getPose } = makeFrame([wall], session);
    const anchor = { anchorSpace };
    const createAnchor = vi.fn(() => anchor);
    const trackedAnchors = new Set<object>();
    Object.assign(frame, { createAnchor, trackedAnchors });

    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);
    expect(createAnchor).toHaveBeenCalledTimes(1);
    // Until the runtime tracks the anchor, the planes stand alone.
    expect(getPose).toHaveBeenLastCalledWith(wall, reference);

    trackedAnchors.add(anchor);
    getPose.mockClear();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);
    expect(getPose).toHaveBeenCalledTimes(2);

    // A redetected plane or a corrected anchor moves alone and must not move the game.
    wall.world.multiply(new THREE.Matrix4().makeTranslation(0, 0, -0.6));
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    anchorSpace.world.multiply(new THREE.Matrix4().makeTranslation(0.05, 0, 0));
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(reference.offsets).toHaveLength(0);

    session.origin = placed(0.8, 0, -0.4, 35);
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).not.toBeNull();
    expect(reference.offsets).toHaveLength(1);
  });

  it('takes an anchor the runtime hands over on a later frame', async () => {
    const session = { origin: identity.clone() };
    const anchorSpace: FakeSpace = { id: 'origin-anchor', world: identity.clone() };
    const { frame, getPose } = makeFrame([], session);
    const anchor = { anchorSpace };
    let handOver: (value: object) => void = () => {};
    const createAnchor = vi.fn(
      () =>
        new Promise<object>((resolve) => {
          handOver = resolve;
        }),
    );
    const trackedAnchors = new Set<object>();
    Object.assign(frame, { createAnchor, trackedAnchors });

    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);
    handOver(anchor);
    await Promise.resolve();
    trackedAnchors.add(anchor);
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);
    expect(getPose).toHaveBeenLastCalledWith(anchorSpace, reference);

    session.origin = placed(0.8, 0, -0.4, 35);
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).not.toBeNull();
    expect(reference.offsets).toHaveLength(1);
  });

  it('holds the reference space where no world-locked space can be read', () => {
    const session = { origin: identity.clone() };
    const plane: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const { frame } = makeFrame([plane], session);
    const lock = createWorldLock();
    // A runtime without offset reference spaces leaves a moved origin alone.
    const bare = { spaceToWorld: (origin: THREE.Matrix4) => origin.clone() };
    lock.reconcile(frame as unknown as XRFrame, bare as unknown as XRReferenceSpace);
    session.origin = placed(0.8, 0, -0.4, 35);
    expect(
      lock.reconcile(frame as unknown as XRFrame, bare as unknown as XRReferenceSpace),
    ).toBeNull();

    // No planes or meshes at all.
    delete (frame as { worldInformation?: unknown }).worldInformation;
    const reference = new FakeReferenceSpace();
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
  });

  it('starts over after reset', () => {
    const session = { origin: identity.clone() };
    const wall: FakeSpace = { id: 'wall', world: placed(2, 1.2, -3) };
    const { frame } = makeFrame([wall], session);
    const reference = new FakeReferenceSpace();
    const lock = createWorldLock();
    lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace);
    lock.reset();

    session.origin = placed(0.8, 0, -0.4, 35);
    expect(
      lock.reconcile(frame as unknown as XRFrame, reference as unknown as XRReferenceSpace),
    ).toBeNull();
    expect(reference.offsets).toHaveLength(0);
  });
});
