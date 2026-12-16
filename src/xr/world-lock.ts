/**
 * Keeps a session's poses in the frame the game started in when a headset recenter moves the
 * reference space origin.
 *
 * The scanned room, the mission and everything placed in it are stored in reference-space
 * coordinates. A Quest recenter or a tracking-origin reset moves that origin: tracked planes and
 * meshes then read at new poses in the same frame, while everything stored keeps its old
 * coordinates. World-locked spaces show the move. When they shift by one transform between two
 * frames, the reference space is rebased by an offset that restores their poses, so the stored
 * coordinates and the room agree again.
 */
import * as THREE from 'three';

interface PointLike {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A pose as `XRFrame.getPose` reports it. */
export interface PoseReading {
  readonly position: PointLike;
  readonly orientation: PointLike & { readonly w: number };
}

/** `XRRigidTransformInit` shape. The platform object is built where the runtime provides it. */
export interface RigidOffset {
  readonly position: { x: number; y: number; z: number };
  readonly orientation: { x: number; y: number; z: number; w: number };
}

export interface OriginShiftThresholds {
  /** Smallest translation, in metres, that counts as a moved origin. */
  readonly translationM: number;
  /** Smallest rotation, in radians, that counts as a moved origin. */
  readonly rotationRad: number;
}

/** Movement of a world-locked space between two frames that counts as a moved origin. */
export const ORIGIN_SHIFT: OriginShiftThresholds = Object.freeze({
  translationM: 0.03,
  rotationRad: THREE.MathUtils.degToRad(2),
});

/** Two spaces' shifts may differ by this much and still be one move of the origin. */
const AGREEMENT: OriginShiftThresholds = Object.freeze({
  translationM: 0.02,
  rotationRad: THREE.MathUtils.degToRad(1),
});

/** World-locked spaces read each frame: the anchor at the origin, then planes and meshes. */
const MAX_TRACKED_SPACES = 8;

const _before = new THREE.Matrix4();
const _now = new THREE.Matrix4();
const _offset = new THREE.Matrix4();
const _position = new THREE.Vector3();
const _orientation = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);

function toMatrix(pose: PoseReading, target: THREE.Matrix4): THREE.Matrix4 {
  return target.compose(
    _position.set(pose.position.x, pose.position.y, pose.position.z),
    _orientation.set(
      pose.orientation.x,
      pose.orientation.y,
      pose.orientation.z,
      pose.orientation.w,
    ),
    _scale,
  );
}

function toOffset(matrix: THREE.Matrix4): RigidOffset {
  matrix.decompose(_position, _orientation, _scale);
  _scale.set(1, 1, 1);
  return {
    position: { x: _position.x, y: _position.y, z: _position.z },
    orientation: {
      x: _orientation.x,
      y: _orientation.y,
      z: _orientation.z,
      w: _orientation.w,
    },
  };
}

/**
 * Offset for an offset reference space in which a space that now reads `now` reads `before`
 * again: `now` followed by the inverse of `before`.
 */
export function originShift(before: PoseReading, now: PoseReading): RigidOffset {
  return toOffset(toMatrix(now, _now).multiply(toMatrix(before, _before).invert()));
}

/** How far apart two poses are: translation in metres and rotation in radians. */
export function poseDistance(
  a: PoseReading,
  b: PoseReading,
): {
  translationM: number;
  rotationRad: number;
} {
  const translationM = Math.hypot(
    a.position.x - b.position.x,
    a.position.y - b.position.y,
    a.position.z - b.position.z,
  );
  const dot =
    a.orientation.x * b.orientation.x +
    a.orientation.y * b.orientation.y +
    a.orientation.z * b.orientation.z +
    a.orientation.w * b.orientation.w;
  return { translationM, rotationRad: 2 * Math.acos(Math.min(1, Math.abs(dot))) };
}

function exceeds(
  distance: { translationM: number; rotationRad: number },
  thresholds: OriginShiftThresholds,
): boolean {
  return (
    distance.translationM >= thresholds.translationM ||
    distance.rotationRad >= thresholds.rotationRad
  );
}

export interface WorldLock {
  /** Forgets every watched space. Call when the session ends. */
  reset(): void;
  /**
   * Reads the watched spaces once per frame, before anything else reads a pose. Returns the offset
   * reference space to read poses in from now on, or `null` when the origin held.
   */
  reconcile(frame: XRFrame, reference: XRReferenceSpace): XRReferenceSpace | null;
}

/** `createAnchor` and `trackedAnchors` exist where the runtime grants the `anchors` feature. */
interface AnchorFrame {
  readonly trackedAnchors?: { has(anchor: unknown): boolean };
  createAnchor?(
    pose: XRRigidTransform,
    space: XRSpace,
  ): XRAnchor | PromiseLike<XRAnchor | undefined> | undefined;
}

interface SourceSpaceHolder {
  readonly planeSpace?: XRSpace;
  readonly meshSpace?: XRSpace;
}

interface Candidate {
  readonly space: XRSpace;
  readonly before: PoseReading | null;
  readonly now: PoseReading;
}

type Voter = Candidate & { readonly before: PoseReading };

function isVoter(candidate: Candidate): candidate is Voter {
  return candidate.before !== null;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return typeof (value as { then?: unknown } | null | undefined)?.then === 'function';
}

export function createWorldLock(): WorldLock {
  let anchor: XRAnchor | null = null;
  let anchorRequested = false;
  /** Last reading of each watched space. `null` until its first reading. */
  const tracked = new Map<XRSpace, PoseReading | null>();

  function read(frame: XRFrame, space: XRSpace, reference: XRReferenceSpace): PoseReading | null {
    const transform = frame.getPose(space, reference)?.transform;
    if (!transform) return null;
    return {
      position: {
        x: transform.position.x,
        y: transform.position.y,
        z: transform.position.z,
      },
      orientation: {
        x: transform.orientation.x,
        y: transform.orientation.y,
        z: transform.orientation.z,
        w: transform.orientation.w,
      },
    };
  }

  /** Asks the runtime for an anchor at the frame's origin once per session. */
  function ensureAnchor(frame: AnchorFrame, reference: XRReferenceSpace): void {
    if (anchor || anchorRequested || typeof frame.createAnchor !== 'function') return;
    anchorRequested = true;
    try {
      const created: XRAnchor | PromiseLike<XRAnchor | undefined> | undefined = frame.createAnchor(
        new XRRigidTransform({ x: 0, y: 0, z: 0 }),
        reference,
      );
      if (isPromiseLike(created)) {
        // The anchors module defines `createAnchor` as a promise. The DOM types call it synchronous.
        void Promise.resolve(created).then(
          (settled) => {
            anchor = settled ?? null;
          },
          () => {
            anchor = null;
          },
        );
        return;
      }
      anchor = created ?? null;
    } catch {
      anchor = null;
    }
  }

  /**
   * The world-locked spaces in this frame: the anchor at the origin once the runtime tracks it,
   * and the planes and meshes. A space that left the scan is forgotten, so a newcomer is never
   * compared against it.
   */
  function watch(frame: AnchorFrame): XRSpace[] {
    const info = (
      frame as {
        worldInformation?: { planes?: Iterable<object>; meshes?: Iterable<object> };
      }
    ).worldInformation;
    const present = new Set<XRSpace>();
    if (anchor && frame.trackedAnchors?.has(anchor)) present.add(anchor.anchorSpace);
    for (const plane of info?.planes ?? []) {
      const space = (plane as SourceSpaceHolder).planeSpace;
      if (space) present.add(space);
    }
    for (const mesh of info?.meshes ?? []) {
      const space = (mesh as SourceSpaceHolder).meshSpace;
      if (space) present.add(space);
    }
    for (const space of [...tracked.keys()]) {
      if (!present.has(space)) tracked.delete(space);
    }
    for (const space of present) {
      if (tracked.size >= MAX_TRACKED_SPACES) break;
      if (!tracked.has(space)) tracked.set(space, null);
    }
    return [...present].filter((space) => tracked.has(space));
  }

  return {
    reset() {
      anchor = null;
      anchorRequested = false;
      tracked.clear();
    },
    reconcile(frame, reference) {
      const anchorFrame = frame as unknown as AnchorFrame;
      ensureAnchor(anchorFrame, reference);
      const candidates: Candidate[] = [];
      for (const space of watch(anchorFrame)) {
        const now = read(frame, space, reference);
        if (now) {
          candidates.push({ space, before: tracked.get(space) ?? null, now });
        }
      }
      const voters = candidates.filter(isVoter);
      const shifts = voters
        .filter((voter) => exceeds(poseDistance(voter.before, voter.now), ORIGIN_SHIFT))
        .map((mover) => originShift(mover.before, mover.now));
      // One move of the origin carries every watched space, so a shift needs a second space behind
      // it unless the lock watches one. A redetected plane or a corrected anchor moves alone and
      // must not move the game.
      const shift =
        shifts.find(
          (candidate) =>
            shifts.filter((other) => !exceeds(poseDistance(candidate, other), AGREEMENT)).length >=
            2,
        ) ?? (voters.length === 1 && shifts.length === 1 ? shifts[0] : null);

      if (shift && typeof reference.getOffsetReferenceSpace === 'function') {
        // Through the rebased space every watched space reads at its pose before the move.
        const inverse = toMatrix(shift, _offset).invert();
        for (const candidate of candidates) {
          tracked.set(
            candidate.space,
            toOffset(toMatrix(candidate.now, _now).premultiply(inverse)),
          );
        }
        return reference.getOffsetReferenceSpace(
          new XRRigidTransform(shift.position, shift.orientation),
        );
      }
      for (const candidate of candidates) tracked.set(candidate.space, candidate.now);
      return null;
    },
  };
}
