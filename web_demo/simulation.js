let wasm, rigs;
const dt = 1 / 60;
let lastPose = -1,
  flying = false,
  batchSize = 0;
const pendingMeshes = new Set(),
  rays = [];
function mesh(id) {
  return [id, wasm.call('mesh', [id & 7, id >> 6, (id >> 3) & 7], [0, 1, 2])];
}
function collectDirty() {
  const bytes = wasm.call('dirty_chunks'),
    mask = new Uint32Array(bytes.buffer, 0, 4);
  const [x, y, z] = new Float32Array(bytes.buffer, 16, 3);
  for (let i = 0; i < mask.length; i++) {
    for (let bits = mask[i]; bits; bits &= bits - 1) {
      pendingMeshes.add(i * 32 + 31 - Math.clz32(bits & -bits));
    }
  }
  const distance = (id) =>
    (16 * (id & 7) + 8 - x) ** 2 +
    (16 * (id >> 6) + 8 - y) ** 2 +
    (16 * ((id >> 3) & 7) + 8 - z) ** 2;
  const nearest = [...pendingMeshes].sort((a, b) => distance(a) - distance(b));
  pendingMeshes.clear();
  for (const id of nearest) pendingMeshes.add(id);
  batchSize = Math.max(2, Math.ceil(nearest.length / 3));
}
function takeMeshes(limit) {
  const meshes = [];
  for (const id of pendingMeshes) {
    meshes.push(mesh(id));
    pendingMeshes.delete(id);
    if (meshes.length >= limit) break;
  }
  return meshes;
}

function publish(states, meshes, scene, effects, weapon, more) {
  const buffers = states.map((s) => s.buffer).concat(meshes.map((m) => m[1].buffer));
  const pose = scene && rigs.call('actors', scene);
  if (pose) buffers.push(pose.buffer);
  if (effects) buffers.push(effects.buffer);
  self.postMessage({ states, meshes, pose, effects, weapon, more }, buffers);
}

async function simulate(data) {
  if (data.init) {
    [wasm, rigs] = await Promise.all([
      engine('/demo/ramshoot_demo.wasm'),
      engine('/demo/rigs.wasm'),
    ]);
    rigs.call('init_rigs');
    wasm.call('init');
    const meshes = Array.from({ length: 128 }, (_, id) => mesh(id));
    const buffers = meshes.map((m) => m[1].buffer);
    const assets = {};
    if (data.assets) {
      assets.geometry = rigs.call('geometry');
      assets.pose = rigs.call('actors', wasm.call('scene', [0], [0]));
      assets.sounds = Array.from({ length: 6 }, (_, i) => rigs.call('sound', [i], [0]));
      buffers.push(
        assets.geometry.buffer,
        assets.pose.buffer,
        ...assets.sounds.map((s) => s.buffer),
      );
    }
    self.postMessage({ meshes, ...assets }, buffers);
    return;
  }
  rays.push(...data.rays);
  const states = [];
  let dirty = false,
    activeEffects = false,
    time;
  for (let i = 0; i < data.steps; i++) {
    if (!flying && rays.length) wasm.call('blast_ray', rays.shift());
    const detonated = wasm.call(
      'advance',
      [dt, data.input | (i === 0 ? data.once : 0), data.yaw, data.pitch, data.walk],
      [1, 4],
    );
    if (detonated[0] && !data.walk) {
      // Show the actual impact and its local meshes before solving detached
      // structures and rigid-body contacts. Both stages own the same world.
      collectDirty();
      states.push(wasm.call('player'));
      publish(
        states.splice(0),
        takeMeshes(pendingMeshes.size),
        wasm.call('scene', [0], [0]),
        wasm.call('effects'),
        data.weapon,
        true,
      );
    }
    wasm.call('collapse');
    wasm.call('step_rubble', [dt]);
    const state = wasm.call('player'),
      u = new Uint32Array(state.buffer);
    states.push(state);
    dirty ||= u[12] > 0;
    flying = u[11] > 0;
    activeEffects ||= !!(u[6] || u[8] || flying);
    time = new Float32Array(state.buffer)[13];
  }
  if (dirty) collectDirty();
  let scene, effects;
  if (time - lastPose >= 1 / 30 || lastPose < 0 || (data.steps === 1 && activeEffects)) {
    scene = wasm.call('scene', [data.walk], [0]);
    lastPose = time;
  }
  if (activeEffects) effects = wasm.call('effects');
  const first = takeMeshes(batchSize);
  publish(states, first, scene, effects, data.weapon, pendingMeshes.size > 0);
  // Continue meshing on the worker while the display presents the nearer chunks.
  while (pendingMeshes.size) {
    const meshes = takeMeshes(batchSize);
    publish([], meshes, null, null, data.weapon, pendingMeshes.size > 0);
  }
}

self.onmessage = ({ data }) => simulate(data).catch((error) => self.reportError(error));
