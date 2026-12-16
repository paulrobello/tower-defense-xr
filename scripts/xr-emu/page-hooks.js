// Runs in the page before any app script, right after IWER's UMD bundle (`window.IWER`).
// Installs an emulated Meta Quest 3 runtime (`forceInstall: true` so desktop Chromium's native
// `navigator.xr` does not silently win), hooks Three.js via `__THREE_DEVTOOLS__`, records
// `requestSession` arguments, subclasses `XRWebGLLayer` to observe `framebufferScaleFactor` and
// `fixedFoveation` writes, and exposes frame-synchronized helpers on `window.__xrEmu`.
(() => {
  const probe = {
    renderers: [],
    scenes: [],
    requests: [],
    layerInits: [],
    foveationWrites: [],
    passes: [],
    // The busiest frames rendered while presenting, counted the way three.js reports a stereo frame.
    // `steady` leaves out the frames in which a radial wheel is fanning open; `opening` holds
    // those. Each peak lists what that frame drew, per object.
    renderBudget: {
      frames: 0,
      steadyMaxCalls: 0,
      steadyMaxTriangles: 0,
      steadyAtMax: null,
      openingFrames: 0,
      openingMaxCalls: 0,
      openingAtMax: null,
    },
    session: null,
    device: null,
    sessionEndedCount: 0,
  };
  window.__xrEmu = probe;

  const devtools = new EventTarget();
  devtools.addEventListener('observe', (event) => {
    const target = event.detail;
    if (target?.isWebGLRenderer) probe.renderers.push(target);
    else if (target?.isScene) probe.scenes.push(target);
  });
  window.__THREE_DEVTOOLS__ = devtools;

  const { XRDevice, metaQuest3 } = window.IWER;
  const device = new XRDevice(metaQuest3, { stereoEnabled: true });
  device.installRuntime({ forceInstall: true });
  device.primaryInputMode = 'controller';
  probe.device = device;

  const recordFoveation = (value) => {
    const last = probe.foveationWrites.at(-1);
    if (!last || last.value !== value) probe.foveationWrites.push({ value, count: 1 });
    else last.count += 1;
  };

  const xr = navigator.xr;
  const requestSession = xr.requestSession.bind(xr);
  xr.requestSession = async (mode, init) => {
    probe.requests.push({
      mode,
      optionalFeatures: Array.isArray(init?.optionalFeatures) ? [...init.optionalFeatures] : [],
      requiredFeatures: Array.isArray(init?.requiredFeatures) ? [...init.requiredFeatures] : [],
      hasDepthSensing: Boolean(init?.depthSensing),
    });
    const session = await requestSession(mode, init);
    const entry = { mode, session, ended: false };
    probe.session = entry;
    session.addEventListener('end', () => {
      entry.ended = true;
      probe.sessionEndedCount += 1;
    });
    // Count XR frames, so a walk can attribute GPU uploads to the frame that made them.
    const requestAnimationFrame = session.requestAnimationFrame.bind(session);
    session.requestAnimationFrame = (callback) =>
      requestAnimationFrame((time, frame) => {
        probe.frameIndex += 1;
        callback(time, frame);
      });
    return session;
  };

  const BaseLayer = window.XRWebGLLayer;
  class RecordingLayer extends BaseLayer {
    constructor(session, context, init = {}) {
      super(session, context, init);
      probe.layerInits.push({
        projection: false,
        framebufferScaleFactor: init?.framebufferScaleFactor ?? 1,
        ...init,
      });
    }
    // Three.js writes `fixedFoveation` only when the getter is defined; IWER's emulation layer
    // leaves it undefined, so define a getter/setter here to observe every write from the app.
    get fixedFoveation() {
      return this.__foveation ?? 0;
    }
    set fixedFoveation(value) {
      this.__foveation = value;
      recordFoveation(value);
    }
  }
  window.XRWebGLLayer = RecordingLayer;

  const Binding = window.XRWebGLBinding;
  if (Binding?.prototype && 'createProjectionLayer' in Binding.prototype) {
    const create = Binding.prototype.createProjectionLayer;
    Binding.prototype.createProjectionLayer = function (init = {}) {
      probe.layerInits.push({
        projection: true,
        framebufferScaleFactor: init?.scaleFactor ?? 1,
        ...init,
      });
      const layer = create.call(this, init);
      if (layer && layer.fixedFoveation === undefined) {
        let current = 0;
        Object.defineProperty(layer, 'fixedFoveation', {
          configurable: true,
          get() {
            return current;
          },
          set(value) {
            current = value;
            recordFoveation(value);
          },
        });
      }
      return layer;
    };
  }

  /** What was on screen: the phase and which interface panels were showing. */
  probe.describeView = () => {
    const app = window.__riftBastionApp;
    const sim = app?.sim?.getState?.();
    return {
      phase: app?.state?.phase ?? null,
      wave: sim?.currentWave ?? null,
      enemies: sim?.enemies?.length ?? null,
      turrets: sim?.turrets?.length ?? null,
      radial: app?.radialControls?.isOpen === true,
      settings: app?.xrSettings?.visible === true,
      missionOverlay: app?.missionOverlay?.visible === true,
      inspector: app?.turretInspector?.visible === true,
      roomMesh: app?.occlusion?.roomMeshRoot?.visible === true,
    };
  };

  /** An object and its ancestors, nearest first: `Mesh:name < Group:name < Group`. */
  const ownerChain = (object, depth) => {
    const names = [];
    for (let node = object; node && names.length < depth; node = node.parent) {
      names.push(`${node.type}${node.name ? `:${node.name}` : ''}`);
    }
    return names.join(' < ');
  };

  probe.wrapRender = (renderer) => {
    if (!renderer || renderer.__xrEmuWrapped) return;
    renderer.__xrEmuWrapped = true;
    // What the frame drew, per object, counted the way three.js counts its draw calls. An object
    // with nothing to draw, such as an instanced mesh with no instances, adds nothing.
    const tally = new Map();
    const renderBufferDirect = renderer.renderBufferDirect;
    renderer.renderBufferDirect = function (...args) {
      const owner = ownerChain(args[4], 4);
      const before = renderer.info.render.calls;
      const result = renderBufferDirect.apply(this, args);
      const drawn = renderer.info.render.calls - before;
      if (drawn > 0) tally.set(owner, (tally.get(owner) ?? 0) + drawn);
      return result;
    };
    const mostDrawn = () => Object.fromEntries([...tally].sort((a, b) => b[1] - a[1]));
    const render = renderer.render.bind(renderer);
    renderer.render = (scene, camera) => {
      if (renderer.xr.isPresenting) {
        probe.passes.push({
          t: performance.now(),
          scene: scene.uuid,
          children: scene.children.length,
          autoClear: renderer.autoClear,
        });
        if (probe.passes.length > 400) probe.passes.splice(0, 200);
      }
      tally.clear();
      const result = render(scene, camera);
      if (renderer.xr.isPresenting) {
        // three.js clears its counters at the start of a render, so after it they hold the frame
        // just drawn, shadow passes and both eyes included.
        const { calls, triangles } = renderer.info.render;
        const budget = probe.renderBudget;
        budget.frames += 1;
        const radial = window.__riftBastionApp?.radialControls;
        if (radial?.isOpen === true && radial.interactive !== true) {
          budget.openingFrames += 1;
          if (calls > budget.openingMaxCalls) {
            budget.openingMaxCalls = calls;
            budget.openingAtMax = { frame: probe.frameIndex, triangles, draws: mostDrawn() };
          }
          return result;
        }
        if (calls > budget.steadyMaxCalls) {
          budget.steadyMaxCalls = calls;
          budget.steadyAtMax = {
            frame: probe.frameIndex,
            ...probe.describeView(),
            draws: mostDrawn(),
          };
        }
        if (triangles > budget.steadyMaxTriangles) budget.steadyMaxTriangles = triangles;
      }
      return result;
    };
  };

  probe.ctx = () => {
    const renderer = probe.renderers[0] ?? null;
    if (renderer) probe.wrapRender(renderer);
    const scene = probe.scenes[0] ?? null;
    const hudRoot =
      probe.scenes.map((s) => s.getObjectByName('rift-bastion-xr-hud')).find(Boolean) ?? null;
    return {
      renderer,
      scene,
      hudRoot,
      app: window.__riftBastionApp ?? null,
    };
  };

  /**
   * GPU upload log. After startUploadLog() every call that allocates storage or moves data on the
   * renderer's WebGL context is recorded against probe.frameIndex and the game phase, as one of:
   *   first   storage a texture or buffer receives for the first time
   *   realloc storage handed to a texture or buffer that already had some, a resize
   *   update  data written into storage that already exists
   * `first` and `realloc` together are the storage uploads that stall a frame. Set
   * probe.uploadCallers before starting to record the JS call sites of those.
   */
  const UPLOAD_ALLOCATIONS = [
    'bufferData',
    'texImage2D',
    'texImage3D',
    'compressedTexImage2D',
    'compressedTexImage3D',
    'texStorage2D',
    'texStorage3D',
  ];
  const UPLOAD_SUB_IMAGES = ['compressedTexSubImage2D', 'compressedTexSubImage3D'];
  const boundTextures = new Map();
  const boundBuffers = new Map();
  const textureFirstFrame = new WeakMap();
  const buffersWithData = new WeakSet();
  probe.frameIndex = 0;
  probe.uploadCallers = false;
  probe.startUploadLog = () => {
    const renderer = probe.renderers[0] ?? window.__riftBastionApp?.shell?.renderer ?? null;
    const gl = renderer?.getContext?.() ?? null;
    if (!gl || gl.__uploadLogged) return Boolean(gl);
    gl.__uploadLogged = true;
    // A draw call is what makes three.js upload an object's buffers and sample its textures, so
    // the object being drawn names the owner of each storage upload.
    const renderBufferDirect = renderer.renderBufferDirect;
    renderer.renderBufferDirect = function (...args) {
      probe.countVfxDraw(args[4]);
      probe.uploadOwner = ownerChain(args[4], 3);
      // three.js uploads an object's attributes when it is first projected for a render, just
      // before its first draw, so the objects first drawn in a frame are the ones it uploaded.
      if (!probe.drawnObjects.has(args[4])) {
        probe.drawnObjects.add(args[4]);
        probe.firstDraws.push({
          frame: probe.frameIndex,
          owner: probe.uploadOwner,
          attributes: Object.keys(args[2].attributes).length + (args[2].index ? 1 : 0),
        });
      }
      try {
        return renderBufferDirect.apply(this, args);
      } finally {
        probe.uploadOwner = '';
      }
    };
    probe.drawnObjects = new WeakSet();
    probe.firstDraws = [];
    // Combat effects are pooled into a few instanced meshes. A walk checks that no XR frame draws
    // more of them than the budget allows, counting draws the way three.js reports them, once per
    // eye. Frame 0 is the desktop view before a session and does not count.
    const vfxDrawLog = {
      frame: 0,
      meshes: new Set(),
      draws: 0,
      maxDraws: 0,
      maxMeshes: [],
      maxFrame: 0,
      frames: 0,
    };
    probe.vfxDrawLog = vfxDrawLog;
    probe.countVfxDraw = (object) => {
      if (probe.frameIndex < 1 || typeof object?.name !== 'string') return;
      if (!object.name.startsWith('vfx-instanced-') && !object.name.startsWith('instanced-fx-')) {
        return;
      }
      if (vfxDrawLog.frame !== probe.frameIndex) {
        vfxDrawLog.frame = probe.frameIndex;
        vfxDrawLog.frames += 1;
        vfxDrawLog.meshes.clear();
        vfxDrawLog.draws = 0;
      }
      vfxDrawLog.meshes.add(object.name);
      vfxDrawLog.draws += 1;
      if (vfxDrawLog.draws > vfxDrawLog.maxDraws) {
        vfxDrawLog.maxDraws = vfxDrawLog.draws;
        vfxDrawLog.maxMeshes = [...vfxDrawLog.meshes];
        vfxDrawLog.maxFrame = probe.frameIndex;
      }
    };
    /** The busiest frame since the log started or was last reset. */
    probe.vfxDrawSummary = () => ({
      maxDraws: vfxDrawLog.maxDraws,
      maxMeshes: [...vfxDrawLog.maxMeshes],
      maxFrame: vfxDrawLog.maxFrame,
      frames: vfxDrawLog.frames,
    });
    probe.resetVfxDrawLog = () => {
      vfxDrawLog.frame = 0;
      vfxDrawLog.meshes.clear();
      vfxDrawLog.draws = 0;
      vfxDrawLog.maxDraws = 0;
      vfxDrawLog.maxMeshes = [];
      vfxDrawLog.maxFrame = 0;
      vfxDrawLog.frames = 0;
    };
    probe.uploadLog = [];
    const wrap = (name, before) => {
      const original = gl[name];
      if (typeof original !== 'function') return;
      gl[name] = function (...args) {
        before(args);
        return original.apply(this, args);
      };
    };
    wrap('bindTexture', ([target, texture]) => boundTextures.set(target, texture));
    wrap('bindBuffer', ([target, buffer]) => boundBuffers.set(target, buffer));
    const bytesOf = (name, args) => {
      for (let i = args.length - 1; i >= 1; i -= 1) {
        const value = args[i];
        if (value && typeof value === 'object' && Number.isFinite(value.byteLength)) {
          return value.byteLength;
        }
      }
      // bufferData(target, size, usage) names its size instead of passing data.
      return name === 'bufferData' && typeof args[1] === 'number' ? args[1] : null;
    };
    for (const name of [
      ...UPLOAD_ALLOCATIONS,
      ...UPLOAD_SUB_IMAGES,
      'bufferSubData',
      'texSubImage2D',
      'texSubImage3D',
    ]) {
      wrap(name, (args) => {
        if (probe.uploadLog.length >= 40000) return;
        const target = args[0];
        let kind = 'update';
        let object = null;
        if (name === 'bufferData') {
          object = boundBuffers.get(target);
          kind = object && buffersWithData.has(object) ? 'realloc' : 'first';
          if (object) buffersWithData.add(object);
        } else if (UPLOAD_ALLOCATIONS.includes(name)) {
          object = boundTextures.get(target);
          kind = object && textureFirstFrame.has(object) ? 'realloc' : 'first';
          if (object) textureFirstFrame.set(object, probe.frameIndex);
        } else if (UPLOAD_SUB_IMAGES.includes(name)) {
          object = boundTextures.get(target);
          // A compressed texture arrives level by level into storage allocated this same frame.
          kind = object && textureFirstFrame.get(object) !== probe.frameIndex ? 'update' : 'first';
        }
        let caller = probe.uploadOwner;
        if (kind !== 'update' && probe.uploadCallers && !caller) {
          caller = new Error().stack
            .split('\n')
            .slice(3, 6)
            .map((line) =>
              line
                .trim()
                .replace(/^at /, '')
                .replace(/\(?https?:\/\/[^ )]*\//, '('),
            )
            .join(' < ');
        }
        probe.uploadLog.push({
          frame: probe.frameIndex,
          kind,
          name,
          bytes: bytesOf(name, args),
          phase: window.__riftBastionApp?.state?.phase ?? null,
          caller,
        });
      });
    }
  };

  /** Per-frame upload counts from `fromFrame` on: the peaks, and what called them. */
  probe.uploadSummary = (fromFrame = 0, peakCount = 6) => {
    const frames = new Map();
    for (const entry of probe.uploadLog ?? []) {
      if (entry.frame < fromFrame) continue;
      const row = frames.get(entry.frame) ?? {
        frame: entry.frame,
        phase: entry.phase,
        first: 0,
        realloc: 0,
        update: 0,
        bytes: 0,
        storageBytes: 0,
        callers: {},
      };
      row[entry.kind] += 1;
      row.bytes += entry.bytes ?? 0;
      if (entry.kind !== 'update') row.storageBytes += entry.bytes ?? 0;
      if (entry.kind !== 'update' && entry.caller) {
        row.callers[entry.caller] = (row.callers[entry.caller] ?? 0) + 1;
      }
      frames.set(entry.frame, row);
    }
    const rows = [...frames.values()];
    const storage = (row) => row.first + row.realloc;
    const peaked = [...rows].sort((a, b) => storage(b) - storage(a)).slice(0, peakCount);
    let largest = null;
    for (const entry of probe.uploadLog ?? []) {
      if (entry.frame < fromFrame || entry.kind === 'update') continue;
      if (!largest || (entry.bytes ?? 0) > largest.bytes) {
        largest = { frame: entry.frame, name: entry.name, bytes: entry.bytes ?? 0 };
      }
    }
    // A texture allocated from its dimensions passes no data, so its size is not in the log.
    const unsized = (probe.uploadLog ?? []).filter(
      (entry) => entry.frame >= fromFrame && entry.kind !== 'update' && entry.bytes === null,
    ).length;
    const firstDraws = new Map();
    for (const draw of probe.firstDraws) {
      const drawn = firstDraws.get(draw.frame) ?? [];
      drawn.push(`${draw.owner} (${draw.attributes})`);
      firstDraws.set(draw.frame, drawn);
    }
    const totals = { first: 0, realloc: 0, update: 0, bytes: 0, storageBytes: 0 };
    const owners = new Map();
    for (const row of rows) {
      totals.first += row.first;
      totals.realloc += row.realloc;
      totals.update += row.update;
      totals.bytes += row.bytes;
      totals.storageBytes += row.storageBytes;
      for (const [caller, count] of Object.entries(row.callers)) {
        owners.set(caller, (owners.get(caller) ?? 0) + count);
      }
    }
    return {
      fromFrame,
      frames: probe.frameIndex - fromFrame,
      totals,
      maxStorage: storage(peaked[0] ?? { first: 0, realloc: 0 }),
      maxUpdate: rows.reduce((most, row) => Math.max(most, row.update), 0),
      maxStorageBytes: Math.max(0, ...rows.map((row) => row.storageBytes)),
      largest,
      unsized,
      owners: [...owners]
        .sort((a, b) => b[1] - a[1])
        .slice(0, peakCount * 2)
        .map(([caller, count]) => `${count}x ${caller}`),
      peaks: peaked.map((row) => ({
        frame: row.frame,
        phase: row.phase,
        storage: storage(row),
        first: row.first,
        realloc: row.realloc,
        update: row.update,
        bytes: row.bytes,
        storageBytes: row.storageBytes,
        callers: Object.entries(row.callers)
          .sort((a, b) => b[1] - a[1])
          .slice(0, 4)
          .map(([caller, count]) => `${count}x ${caller}`),
        firstDraws: (firstDraws.get(row.frame) ?? []).slice(0, 12),
        uploads: (probe.uploadLog ?? [])
          .filter((entry) => entry.frame === row.frame && entry.kind !== 'update')
          .map(
            (entry) =>
              `${entry.name}:${entry.bytes ?? '?'}${entry.caller ? ` @${entry.caller}` : ''}`,
          )
          .slice(0, peakCount * 10),
      })),
    };
  };

  /**
   * Seated or standing head pose in tracking (`local-floor`) space, looking down -Z with optional
   * pitch and yaw in radians (yaw counter-clockwise about +Y, applied before pitch).
   */
  probe.setHead = (y, pitch = 0, yaw = 0) => {
    device.position.set(0, y, 0);
    const sp = Math.sin(pitch / 2);
    const cp = Math.cos(pitch / 2);
    const sy = Math.sin(yaw / 2);
    const cy = Math.cos(yaw / 2);
    device.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp);
  };

  /** World position of a named Object3D across observed Three.js scenes. */
  probe.worldOf = (name) => {
    const node = probe.scenes.map((s) => s.getObjectByName(name)).find(Boolean) ?? null;
    if (!node) return null;
    node.updateWorldMatrix(true, false);
    const e = node.matrixWorld.elements;
    return { x: e[12], y: e[13], z: e[14] };
  };

  /**
   * Resolves after `n` XR frames (`session.requestAnimationFrame`). Pose writes via `setHead` or
   * controller pose updates reach Three.js only on the next XR frame, so await this before reading
   * derived camera or ray state.
   */
  probe.frames = (n = 2) =>
    new Promise((done) => {
      const session = probe.session?.session;
      if (!session || probe.session.ended) {
        done(0);
        return;
      }
      let left = Math.max(1, Math.floor(n));
      const step = () => {
        left -= 1;
        if (left <= 0) done(n);
        else session.requestAnimationFrame(step);
      };
      session.requestAnimationFrame(step);
    });

  /** Head position on the next XR frame, read in the given reference space. */
  probe.headPositionIn = (space) =>
    new Promise((done) => {
      const session = probe.session?.session;
      if (!session || probe.session.ended) {
        done(null);
        return;
      }
      session.requestAnimationFrame((_time, frame) => {
        const transform = frame.getViewerPose(space)?.transform;
        done(
          transform
            ? { x: transform.position.x, y: transform.position.y, z: transform.position.z }
            : null,
        );
      });
    });

  // Column-major 4x4, as gl-matrix and Three.js keep it: a turn of `yaw` about +Y with the
  // translation in the last column.
  const originMove = (x, y, z, yaw) => {
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, x, y, z, 1];
  };
  const premultiply = (move, matrix) => {
    const product = new Array(16);
    for (let column = 0; column < 4; column += 1) {
      for (let row = 0; row < 4; row += 1) {
        let sum = 0;
        for (let k = 0; k < 4; k += 1) sum += move[k * 4 + row] * matrix[column * 4 + k];
        product[column * 4 + row] = sum;
      }
    }
    for (let i = 0; i < 16; i += 1) matrix[i] = product[i];
  };

  /**
   * Moves the headset's own reference origin the way a Quest recenter does: `x`, `y`, `z` metres
   * and `yaw` radians. The head and the controllers then read at new poses in that space. The
   * emulator has no recenter, so the move is written into the space record its runtime keeps on
   * the reference space Three.js renders in, which must still be the headset's own. Resolves with
   * the head's position in that space before and after the move.
   */
  probe.recenterReferenceOrigin = async ({ x = 0, y = 0, z = 0, yaw = 0 } = {}) => {
    if (!probe.headsetReference) {
      probe.headsetReference = probe.renderers[0]?.xr.getReferenceSpace() ?? null;
    }
    const space = probe.headsetReference;
    if (!space) throw new Error('no headset reference space to move');
    const record = Object.getOwnPropertySymbols(space)
      .map((symbol) => space[symbol])
      .find((value) => value !== null && typeof value === 'object' && 'offsetMatrix' in value);
    if (!record) throw new Error('the emulator reference space has no space record');

    const before = await probe.headPositionIn(space);
    premultiply(originMove(x, y, z, yaw), record.offsetMatrix);
    space.dispatchEvent(new window.XRReferenceSpaceEvent('reset', { referenceSpace: space }));
    const after = await probe.headPositionIn(space);
    return { before, after };
  };
})();
