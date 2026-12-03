const el = (id) => document.getElementById(id);
let refreshTimer, request;
async function refresh() {
  clearTimeout(refreshTimer);
  request?.abort();
  if (document.hidden) return;
  const controller = new AbortController();
  request = controller;
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const response = await fetch('/status.json', { cache: 'no-store', signal: controller.signal });
    if (!response.ok) throw Error(response.status);
    const s = await response.json();
    el('livemap').textContent = s.map;
    el('rate').textContent = s.tick_hz + ' Hz / ' + s.max_players + ' cap';
    el('players').textContent = s.humans + ' / ' + s.bots;
    el('tickets').textContent = s.tickets_a + ' vs ' + s.tickets_b;
    el('teamA').textContent = 'A ' + s.tickets_a;
    el('teamB').textContent = 'B ' + s.tickets_b;
    el('balance').style.width = (100 * s.tickets_a) / Math.max(1, s.tickets_a + s.tickets_b) + '%';
    el('address').textContent = s.udp_endpoint;
    el('wake').textContent = s.accepting ? 'Online' : 'Match full';
    el('wake').dataset.online = true;
  } catch {
    if (request === controller) {
      el('wake').textContent = 'Waking';
      el('wake').dataset.online = false;
    }
  } finally {
    clearTimeout(timeout);
    if (request === controller && !document.hidden) refreshTimer = setTimeout(refresh, 8000);
  }
}
document.addEventListener('visibilitychange', refresh);
refresh();
el('copy').onclick = async () => {
  const node = el('address'),
    label = el('copy').lastElementChild;
  try {
    await navigator.clipboard.writeText(node.textContent);
    label.textContent = 'Copied ✓';
  } catch {
    const selection = getSelection(),
      range = document.createRange();
    range.selectNodeContents(node);
    selection.removeAllRanges();
    selection.addRange(range);
    label.textContent = 'Selected';
  }
  setTimeout(() => (label.textContent = 'Copy ↗'), 1800);
};
function svgNode(parent, name, attrs) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', name);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  parent.append(node);
  return node;
}
function anatomy() {
  const svg = el('drawing'),
    layer = +el('slice').value;
  svg.replaceChildren();
  const names = ['ROOF', 'STRUCTURE', 'WALLS', 'VOIDS'];
  el('slice').setAttribute('aria-valuetext', names[layer]);
  const pt = (o, x, y, z) => [o + (x - z) * 6.6, 149 + (x + z) * 3 - y * 6];
  function block(group, o, x, y, z, w, h, d, palette) {
    const A = pt(o, x, y + h, z),
      B = pt(o, x + w, y + h, z),
      C = pt(o, x + w, y + h, z + d),
      D = pt(o, x, y + h, z + d);
    const face = (points, fill) =>
      svgNode(group, 'polygon', {
        points: points.map((p) => p.join(',')).join(' '),
        fill,
        stroke: '#373a33',
        'stroke-width': 0.55,
        'stroke-linejoin': 'round',
      });
    face([D, C, pt(o, x + w, y, z + d), pt(o, x, y, z + d)], palette[1]);
    face([B, C, pt(o, x + w, y, z + d), pt(o, x + w, y, z)], palette[2]);
    face([A, B, C, D], palette[0]);
  }
  const concrete = ['#eee5d3', '#bcaf96', '#a09380'],
    wood = ['#db9a74', '#bd6346', '#99442f'],
    steel = ['#849aab', '#58738c', '#395574'];
  // The roof floats above its bearings, beams and cut walls. Removing
  // each level exposes the one beneath in the same projection.
  const o = 255,
    rows = [
      { y: 23, text: 'ROOF SLAB' },
      { y: 15, text: 'BEAM FRAME' },
      { y: 7, text: 'MASONRY' },
      { y: 0, text: 'DOOR & WINDOW VOIDS' },
    ];
  for (let i = 3; i >= layer; i--) {
    const g = svgNode(svg, 'g', {}),
      row = rows[i],
      y = row.y;
    if (i === 3) {
      block(g, o, 0, 0, 0, 15, 0.45, 9, concrete);
      for (const [x, w] of [
        [2, 2],
        [6, 3],
        [11, 2],
      ])
        block(g, o, x, 0.45, 7, w, 0.2, 1.6, ['#edbb98', '#c83e2b', '#a84d35']);
    } else if (i === 2) {
      for (const z of [0, 8])
        for (let x = 0; x < 15; x++) {
          const opening = x === 6 || x === 7 || x === 8;
          if (!opening) block(g, o, x, y, z, 1, x % 4 === 2 || x % 4 === 3 ? 1.5 : 4, 1, wood);
          block(g, o, x, y + 4, z, 1, 0.65, 1, wood);
        }
      for (const z of [1, 3, 5, 7]) block(g, o, 14, y, z, 1, 4.6, 1, wood);
    } else if (i === 1) {
      for (const z of [0, 8])
        for (const x of [0, 7, 14]) block(g, o, x, y - 2.5, z, 0.7, 3.8, 0.7, steel);
      for (const z of [0, 4, 8]) block(g, o, 0, y + 1, z, 15, 0.6, 0.65, steel);
      for (const x of [0, 7, 14]) block(g, o, x, y + 0.5, 0, 0.7, 0.5, 9, steel);
    } else for (let x = 0; x < 15; x++) block(g, o, x, y, 0, 0.97, 0.65, 9, concrete);
    const a = pt(o, 15, y + 0.5, 0),
      b = [a[0] + 22, a[1] - 12],
      right = 425;
    svgNode(svg, 'polyline', {
      points: [a, b, [right, b[1]]].map((p) => p.join(',')).join(' '),
      fill: 'none',
      stroke: '#9d998e',
      'stroke-width': 0.8,
    });
    const label = svgNode(svg, 'text', {
      x: right + 7,
      y: b[1] + 3,
      fill: i === layer ? '#c83e2b' : '#514e47',
      'font-size': 9,
      'font-family': 'monospace',
      'letter-spacing': 1,
    });
    label.textContent = '0' + (i + 1) + ' / ' + row.text;
  }
}
el('slice').addEventListener('input', anatomy);
anatomy();
// Paint one miniature of the actual Utzon mesh per team. Reusing the two
// sprites keeps all 254 figures cheap even when the district is animating.
function formation(geometry, pose) {
  const root = el('formation');
  root.replaceChildren();
  const defs = svgNode(root, 'defs', {}),
    view = new DataView(geometry.buffer, geometry.byteOffset);
  const numVB = view.getUint32(0, true),
    numIB = view.getUint32(4 + numVB, true),
    end = 8 + numVB + numIB;
  const first = view.getUint32(end, true),
    count = view.getUint32(end + 4, true);
  const rig = new DataView(pose.buffer, pose.byteOffset),
    joints = 8 + rig.getUint32(0, true);
  const triangles = [];
  function point(index) {
    const at = 4 + 32 * index,
      j = rig.getUint32(4 + 68, true) + (view.getUint32(at + 24, true) & 255);
    const local = [0, 4, 8].map((o) => view.getFloat32(at + o, true));
    local.push(1);
    return [0, 1, 2].map((row) =>
      local.reduce(
        (v, k, i) => v + k * rig.getFloat32(joints + j * 48 + 16 * row + 4 * i, true),
        0,
      ),
    );
  }
  for (let i = first; i < first + count; i += 3) {
    const ids = [0, 1, 2].map((n) => view.getUint16(8 + numVB + 2 * (i + n), true));
    const points = ids.map(point),
      normal = unit(cross(sub(points[1], points[0]), sub(points[2], points[0])));
    triangles.push({
      points,
      depth: points.reduce((d, p) => d + p[2] - 0.3 * p[0], 0),
      shade: 0.68 + 0.32 * Math.max(0, dot(normal, [-0.6, 0.65, 0.46])),
      swatch: view.getUint8(4 + ids[0] * 32 + 25),
    });
  }
  triangles.sort((a, b) => a.depth - b.depth);
  for (let team = 0; team < 2; team++) {
    const icon = document.createElement('canvas');
    icon.width = 48;
    icon.height = 64;
    const ctx = icon.getContext('2d');
    for (const tri of triangles) {
      ctx.beginPath();
      for (const [x, y, z] of tri.points)
        ctx.lineTo(24 + (x + 0.3 * z) * 29, 60 - (y + 0.06 * z) * 29);
      ctx.closePath();
      const tone = team ? [44, 90, 160] : [200, 62, 43];
      const rgb = tri.swatch === 3 ? [232, 222, 204] : tri.swatch === 2 ? [51, 51, 48] : tone;
      ctx.fillStyle = 'rgb(' + rgb.map((v) => Math.round(v * tri.shade)).join(',') + ')';
      ctx.fill();
    }
    const id = 'formation-' + team;
    svgNode(defs, 'image', { id, href: icon.toDataURL(), width: 17, height: 20 });
    for (let i = 0; i < 127; i++)
      svgNode(root, 'use', {
        href: '#' + id,
        x: 3 + team * 298 + (i % 16) * 17,
        y: 2 + Math.floor(i / 16) * 20,
      });
  }
}

// Compute v2 owns its state. Copy a result only inside its begin/run/release
// lifetime. The descriptor supplies entry IDs across compiler revisions.
async function engine(path) {
  const response = await fetch(path);
  if (!response.ok) throw Error('Wasm download failed');
  const { module, instance } = await WebAssembly.instantiateStreaming(response, {});
  const desc = JSON.parse(
    new TextDecoder().decode(WebAssembly.Module.customSections(module, 'hirsel.compute.v2')[0]),
  ).descriptor;
  const ids = new Map(desc.entries.map((row) => [row.path.at(-1), row.id]));
  const e = instance.exports,
    control = new Uint32Array(e.memory.buffer, e.hc_control(), 10);
  function call(name, values = [], integers = []) {
    const raw = values instanceof Uint8Array;
    const length = raw ? values.length : values.length * 4;
    let status = e.hc_begin(ids.get(name), length, 120000000n, 24000000000n, 0n, 0n);
    if (status) throw Error(name + ' begin ' + status);
    try {
      const input = new DataView(e.memory.buffer, control[2], length);
      if (raw) new Uint8Array(e.memory.buffer, control[2], length).set(values);
      else
        values.forEach((v, i) =>
          integers.includes(i) ? input.setUint32(i * 4, v, true) : input.setFloat32(i * 4, v, true),
        );
      status = e.hc_run();
      if (status) throw Error(name + ' failed ' + status + ' / ' + control[6]);
      return new Uint8Array(e.memory.buffer, control[4], control[5]).slice();
    } finally {
      e.hc_release();
    }
  }
  return { call, close: () => e.hc_close() };
}
function districtAudio(wasm) {
  let context,
    master,
    enabled = false,
    theme,
    loadingTheme,
    unlocked = false;
  const bank = new Map();
  function label() {
    el('audio').textContent = enabled ? 'Mute' : 'Audio on';
    el('audio').setAttribute('aria-pressed', String(enabled));
  }
  async function enable() {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    try {
      if (!context) {
        context = new Audio();
        master = context.createGain();
        master.connect(context.destination);
      }
      enabled = true;
      master.gain.value = 0.75;
      label();
      await context.resume();
      if (!theme && !loadingTheme) {
        loadingTheme = true;
        try {
          const response = await fetch('/demo/theme.ogg');
          if (!response.ok) return;
          const buffer = await context.decodeAudioData(await response.arrayBuffer());
          theme = context.createBufferSource();
          theme.buffer = buffer;
          theme.loop = true;
          const music = context.createGain();
          music.gain.value = 0.19;
          theme.connect(music).connect(master);
          theme.start();
        } finally {
          loadingTheme = false;
        }
      }
    } catch {
      /* Audio may be unavailable on this device. */
    }
  }
  el('audio').onclick = () => {
    unlocked = true;
    if (enabled) {
      enabled = false;
      master.gain.value = 0;
      label();
    } else enable();
  };
  return {
    gesture() {
      if (!unlocked) {
        unlocked = true;
        enable();
      }
    },
    play(index) {
      if (!enabled || !context || context.state !== 'running') return;
      if (!bank.has(index)) {
        const bytes = wasm.call('sound', [index], [0]);
        const samples = new Float32Array(bytes.buffer, 4);
        const buffer = context.createBuffer(2, samples.length / 2, 48000);
        for (let c = 0; c < 2; c++) {
          const channel = buffer.getChannelData(c);
          for (let i = 0; i < channel.length; i++) channel[i] = samples[2 * i + c];
        }
        bank.set(index, buffer);
      }
      const node = context.createBufferSource();
      node.buffer = bank.get(index);
      node.connect(master);
      node.start();
    },
  };
}
async function exhibit() {
  const canvas = el('model'),
    stage = el('stage'),
    loading = el('loading'),
    walk = el('walk'),
    reset = el('reset');
  const gpu = renderer(canvas),
    [wasm, rigs] = await Promise.all([
      engine('/demo/ramshoot_demo.wasm'),
      engine('/demo/rigs.wasm'),
    ]);
  const audio = districtAudio(rigs);
  let walkMode = false,
    blend = 0,
    keys = 0,
    busy = true;
  let yaw = Math.PI,
    pitch = -0.045,
    player = [46.75, 4.05, 40],
    cam,
    last,
    t = 0,
    lastPatrol = -1,
    jumpQueued = false,
    physicsSeconds = 0,
    movingScale = 1,
    windowFrames = 0,
    windowSeconds = 0;
  let eyeHeight = 1.55,
    weapon = 1,
    firing = false,
    tap = false,
    ads = false,
    hitUntil = 0,
    tilt = 0;
  let shots = 0,
    hits = 0,
    blasts = 0,
    drag,
    locked = false;
  function selectWeapon(id) {
    weapon = id;
    el('ar').setAttribute('aria-pressed', String(id === 1));
    el('rpg').setAttribute('aria-pressed', String(id === 2));
    stage.dataset.weapon = String(id);
    if (walkMode) canvas.focus({ preventScroll: true });
  }
  el('ar').onclick = () => selectWeapon(1);
  el('rpg').onclick = () => selectWeapon(2);
  const marks = [
    ['A3', [49, 13, 22]],
    ['B-2', [24, 17, 40]],
    ['R-17', [64, 12, 65]],
    ['S-6', [80, 13, 106]],
  ].map(([key, pos]) => {
    const node = document.createElement('span');
    node.className = 'pin';
    node.dataset.key = key;
    node.textContent = key;
    stage.append(node);
    return { node, pos };
  });
  function mesh(x, y, z) {
    const data = wasm.call('mesh', [x, y, z], [0, 1, 2]);
    gpu.chunk(x + 8 * z + 64 * y, data.subarray(4));
  }
  function mode(value) {
    walkMode = value;
    firing = tap = ads = false;
    drag = null;
    if (!value && document.pointerLockElement === canvas) document.exitPointerLock();
    if (value) selectWeapon(1);
    keys = 0;
    jumpQueued = false;
    physicsSeconds = 0;
    stage.dataset.walk = value;
    walk.textContent = value ? 'Return to model (Esc)' : 'Walk around (WASD)';
    el('projection').textContent = value ? 'Soldier view' : 'Isometric projection';
    el('hint').textContent = value
      ? 'Shift sprint · C crouch · Space jump · RMB aim'
      : '⊹  Click to blast';
    if (value) canvas.focus({ preventScroll: true });
  }
  async function init(first) {
    busy = true;
    walk.disabled = reset.disabled = true;
    loading.hidden = false;
    loading.textContent = 'Assembling district…';
    if (!first) {
      wasm.close();
      rigs.close();
      mode(false);
    }
    wasm.call('init');
    rigs.call('init_rigs');
    if (first) {
      const data = rigs.call('geometry');
      gpu.geometry(data);
      formation(data, rigs.call('actors', wasm.call('scene', [0], [0])));
    }
    for (let y = 0; y < 2; y++)
      for (let z = 0; z < 8; z++) {
        for (let x = 0; x < 8; x++) mesh(x, y, z);
        if (z % 2 === 1) await new Promise((r) => requestAnimationFrame(r));
      }
    player = [46.75, 4.05, 40];
    yaw = Math.PI;
    pitch = -0.045;
    blend = 0;
    shots = hits = blasts = t = tilt = hitUntil = 0;
    el('hits').value = el('carved').value = '0';
    Object.assign(stage.dataset, { hits: '0', shots: '0', rubble: '0', rocket: '0', carved: '0' });
    eyeHeight = 1.55;
    stage.dataset.impacts = '0';
    busy = false;
    walk.disabled = reset.disabled = false;
    loading.hidden = true;
    mode(false);
    gpu.effects(new Uint8Array(4));
    lastPatrol = -1;
  }
  await init(true);
  function frame(now) {
    const dt = Math.max(0, Math.min(0.12, (now - (last ?? now)) / 1000));
    last = now;
    if (!busy && !document.hidden) {
      physicsSeconds += dt;
      let dirty = false;
      while (physicsSeconds >= 1 / 60) {
        physicsSeconds -= 1 / 60;
        const input =
          (keys & ~16) |
          (jumpQueued ? 16 : 0) |
          (firing || tap ? 128 : 0) |
          (weapon === 2 ? 256 : 0) |
          (ads ? 512 : 0);
        const bytes = wasm.call('tick', [1 / 60, input, yaw, pitch, +walkMode], [1, 4]);
        const f = new Float32Array(bytes.buffer),
          u = new Uint32Array(bytes.buffer);
        player = Array.from(f.subarray(0, 3));
        eyeHeight = f[3];
        tilt = f[14];
        t = f[13];
        jumpQueued = tap = false;
        if (u[6] > shots) audio.play(weapon === 1 ? 0 : 1);
        if (u[7] > hits) {
          hitUntil = t + 0.2;
          audio.play(4);
        }
        if (u[8] > blasts) {
          audio.play(2);
          if (u[10]) audio.play(3);
        }
        shots = u[6];
        hits = u[7];
        blasts = u[8];
        dirty ||= u[12] > 0;
        Object.assign(stage.dataset, {
          position: player.join(','),
          eye: eyeHeight,
          speed: f[4],
          grounded: u[5],
          hits,
          shots,
          impacts: blasts,
          carved: u[9],
          rubble: u[10],
          rocket: u[11],
          seconds: t,
        });
        if (el('hits').value !== String(hits)) el('hits').value = hits;
        if (el('carved').value !== String(u[9])) el('carved').value = u[9];
      }
      if (dirty) {
        const ids = new Uint32Array(wasm.call('dirty_chunks').buffer);
        const affected = new Set(ids.subarray(1));
        for (const id of ids.subarray(1)) {
          const x = id % 8,
            z = (id >> 3) % 8,
            y = id >> 6;
          // Adjacent meshes own the newly exposed face on a chunk seam.
          if (x > 0) affected.add(id - 1);
          if (x < 7) affected.add(id + 1);
          if (z > 0) affected.add(id - 8);
          if (z < 7) affected.add(id + 8);
          affected.add(y === 0 ? id + 64 : id - 64);
        }
        for (const id of affected) mesh(id % 8, id >> 6, (id >> 3) % 8);
      }
      el('sight').classList.toggle('hit', t < hitUntil);
      blend += (Number(walkMode) - blend) * (1 - Math.exp(-dt * 6.8));
      if (Math.abs(Number(walkMode) - blend) < 0.002) blend = Number(walkMode);
      // Keep the poster sharp at rest. Lower the moving camera's fill cost
      // when the measured frame interval exceeds the display budget.
      const moving = walkMode && ((keys & 15) !== 0 || blend < 1 || drag?.moved);
      if (moving) {
        windowSeconds += dt;
        windowFrames++;
        if (windowFrames >= 8) {
          const interval = windowSeconds / windowFrames;
          if (interval > 0.0178) movingScale = Math.max(0.56, movingScale * 0.8);
          else if (interval < 0.015) movingScale = Math.min(1, movingScale + 0.08);
          windowFrames = 0;
          windowSeconds = 0;
        }
      } else {
        windowFrames = 0;
        windowSeconds = 0;
      }
      const ratio = Math.min(devicePixelRatio || 1, 1.65) * (moving ? movingScale : 1),
        w = Math.max(1, Math.round(canvas.clientWidth * ratio)),
        h = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const aspect = w / h,
        isoEye = [165, 102, 197],
        isoF = unit(sub([64, 4, 64], isoEye)),
        look = [
          Math.sin(yaw) * Math.cos(pitch + tilt),
          Math.sin(pitch + tilt),
          Math.cos(yaw) * Math.cos(pitch + tilt),
        ];
      const eye = mix(isoEye, add(player, [0, eyeHeight, 0]), blend);
      cam = camera(
        eye,
        unit(mix(isoF, look, blend)),
        aspect,
        Math.max(52, 96 / aspect) * (1 - blend),
        0.65 * blend,
      );
      if (t - lastPatrol >= 1 / 30 || lastPatrol < 0) {
        gpu.patrol(rigs.call('actors', wasm.call('scene', [+walkMode], [0])));
        lastPatrol = t;
      }
      if (shots || blasts || stage.dataset.rocket === '1') gpu.effects(wasm.call('effects'));
      gpu.draw(cam, t, moving);
      if (!stage.dataset.ready) stage.dataset.ready = 'true';
      if (blend < 0.002)
        for (const { node, pos } of marks) {
          const rel = sub(pos, cam.eye);
          node.style.left = 50 + (50 * dot(rel, cam.right)) / (cam.ortho * aspect) + '%';
          node.style.top = 'calc(' + (50 - (50 * dot(rel, cam.up)) / cam.ortho) + '% - 13px)';
          node.hidden = false;
        }
      else for (const { node } of marks) node.hidden = true;
    }
    requestAnimationFrame(frame);
  }
  walk.onclick = () => {
    audio.gesture();
    mode(!walkMode);
  };
  reset.onclick = () => {
    if (!busy) init(false).catch(failure);
  };
  const touchPad = el('touchpad');
  touchPad.addEventListener('pointerdown', (e) => {
    const bit = +e.target.dataset.bit;
    if (!bit) return;
    e.preventDefault();
    e.target.setPointerCapture(e.pointerId);
    if (bit === 16 && !(keys & bit)) jumpQueued = true;
    keys |= bit;
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    touchPad.addEventListener(type, (e) => (keys &= ~(+e.target.dataset.bit || 0)));
  const controls = {
    KeyW: 1,
    KeyS: 2,
    KeyA: 4,
    KeyD: 8,
    Space: 16,
    ShiftLeft: 32,
    ShiftRight: 32,
    KeyC: 64,
    ControlLeft: 64,
    ControlRight: 64,
  };
  window.addEventListener('keydown', (e) => {
    if (
      busy ||
      (e.ctrlKey && !walkMode) ||
      e.altKey ||
      e.metaKey ||
      e.target.matches('input,textarea')
    )
      return;
    if (e.code === 'Escape') {
      mode(false);
      return;
    }
    if (walkMode && (e.code === 'Digit1' || e.code === 'Digit2')) {
      selectWeapon(e.code === 'Digit1' ? 1 : 2);
      return;
    }
    if (e.code === 'KeyR') {
      if (!e.repeat) reset.click();
      return;
    }
    const bit = controls[e.code];
    if (
      !bit ||
      (!walkMode &&
        (bit === 16 ||
          stage.getBoundingClientRect().bottom < 0 ||
          stage.getBoundingClientRect().top > innerHeight))
    )
      return;
    e.preventDefault();
    if (!walkMode) {
      audio.gesture();
      mode(true);
    }
    if (bit === 16 && !(keys & bit)) jumpQueued = true;
    keys |= bit;
  });
  window.addEventListener('keyup', (e) => (keys &= ~(controls[e.code] || 0)));
  window.addEventListener('blur', () => {
    keys = 0;
    firing = tap = ads = false;
    drag = null;
  });
  function blast(px, py) {
    const rect = canvas.getBoundingClientRect(),
      nx = (((px - rect.left) / rect.width) * 2 - 1) * cam.aspect,
      ny = 1 - ((py - rect.top) / rect.height) * 2;
    const offset = add(scale(cam.right, nx), scale(cam.up, ny)),
      dir = unit(add(cam.forward, scale(offset, cam.perspective)));
    let origin = add(cam.eye, scale(offset, cam.ortho));
    // Start the voxel traversal at the slab boundary, including camera rays
    // which originate well beyond the district in orthographic projection.
    let lo = 0,
      hi = Infinity;
    for (let i = 0; i < 3; i++) {
      const max = [128, 32, 128][i];
      if (Math.abs(dir[i]) < 1e-8) {
        if (origin[i] < 0 || origin[i] >= max) return;
        continue;
      }
      const a = -origin[i] / dir[i],
        b = (max - origin[i]) / dir[i];
      lo = Math.max(lo, Math.min(a, b));
      hi = Math.min(hi, Math.max(a, b));
    }
    if (hi <= lo) return;
    origin = add(origin, scale(dir, lo + 0.0001));
    wasm.call('blast_ray', [...origin, ...dir]);
    audio.play(1);
    stage.dataset.rocket = '1';
  }
  function look(dx, dy) {
    yaw -= dx * 0.003;
    pitch = Math.max(-1.45, Math.min(1.45, pitch - dy * 0.003));
  }
  document.addEventListener('pointerlockchange', () => {
    const active = document.pointerLockElement === canvas;
    if (locked && !active && walkMode) mode(false);
    locked = active;
  });
  document.addEventListener('mousemove', (e) => {
    if (locked && walkMode) look(e.movementX, e.movementY);
  });
  canvas.oncontextmenu = (e) => e.preventDefault();
  canvas.onpointerdown = (e) => {
    if (busy) return;
    audio.gesture();
    if (walkMode && e.button === 2) {
      ads = true;
      return;
    }
    if (e.button !== 0) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
    if (!locked) canvas.setPointerCapture(e.pointerId);
    if (walkMode) {
      tap = firing = true;
      if (!locked && e.pointerType === 'mouse') {
        try {
          canvas.requestPointerLock?.()?.catch(() => {});
        } catch {}
      }
    }
  };
  canvas.onpointermove = (e) => {
    if (locked || !drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y;
    if (dx || dy) {
      drag.moved = true;
      if (walkMode) look(dx, dy);
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  document.addEventListener('pointerup', (e) => {
    if (e.button === 2) {
      ads = false;
      return;
    }
    if (!walkMode && drag?.id === e.pointerId && !drag.moved && cam) blast(e.clientX, e.clientY);
    firing = false;
    drag = null;
  });
  canvas.onpointercancel = () => {
    drag = null;
    firing = tap = ads = false;
  };
  requestAnimationFrame(frame);
}
function failure(e) {
  el('loading').hidden = false;
  el('loading').textContent = 'Model unavailable · ' + e.message;
  console.error(e);
}
exhibit().catch(failure);
