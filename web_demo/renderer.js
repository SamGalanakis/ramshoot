const add = (a, b) => a.map((v, i) => v + b[i]),
  sub = (a, b) => a.map((v, i) => v - b[i]);
const scale = (a, k) => a.map((v) => v * k),
  dot = (a, b) => a.reduce((n, v, i) => n + v * b[i], 0);
const unit = (a) => scale(a, 1 / Math.hypot(...a)),
  cross = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
function camera(eye, forward, aspect, ortho, perspective) {
  const right = unit(cross(forward, [0, 1, 0])),
    up = cross(right, forward);
  const near = 0.08,
    far = 800,
    zn = ortho + perspective * near,
    zf = ortho + perspective * far;
  const z = (zn + zf) / (far - near),
    offset = -zn - z * near;
  const rows = [scale(right, 1 / aspect), up, scale(forward, z), scale(forward, perspective)];
  const translation = rows.map((r) => -dot(r, eye));
  translation[2] += offset;
  translation[3] += ortho;
  const matrix = new Float32Array(16);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) matrix[j * 4 + i] = rows[i][j];
    matrix[12 + i] = translation[i];
  }
  return { eye, forward, right, up, ortho, perspective, aspect, matrix };
}

function renderer(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false });
  if (!gl) throw Error('WebGL2 is unavailable');
  function program(vertex, fragment = sceneFragment()) {
    const prog = gl.createProgram();
    for (const [type, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
        throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(prog, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog));
    const result = { prog };
    for (let i = 0; i < gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS); i++) {
      const name = gl.getActiveUniform(prog, i).name;
      result[name.replace('[0]', '')] = gl.getUniformLocation(prog, name);
    }
    return result;
  }
  const depthPass = program(depthVertex, depthFragment),
    quads = program(quadVertex),
    actor = program(actorVertex, sceneFragment(true)),
    viewmodel = program(actorVertex, heldFragment),
    plane = program(planeVertex),
    sprite = program(spriteVertex, spriteFragment);
  const spriteVAO = gl.createVertexArray(),
    spriteBuffer = gl.createBuffer();
  gl.bindVertexArray(spriteVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuffer);
  for (const [loc, count, off] of [
    [0, 4, 0],
    [1, 4, 16],
    [2, 1, 20],
    [3, 4, 24],
  ]) {
    gl.enableVertexAttribArray(loc);
    if (loc === 2) gl.vertexAttribIPointer(loc, 1, gl.UNSIGNED_INT, 40, off);
    else
      gl.vertexAttribPointer(
        loc,
        count,
        loc === 1 ? gl.UNSIGNED_BYTE : gl.FLOAT,
        loc === 1,
        40,
        off,
      );
    gl.vertexAttribDivisor(loc, 1);
  }
  let spriteCapacity = 0,
    spriteCount = 0,
    light = [0, 0, 0, 0],
    lightPower = 0;
  function effects(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset);
    spriteCount = v.getUint32(0, true);
    const previousPower = lightPower;
    lightPower = 0;
    for (let i = 0; i < spriteCount; i++) {
      const o = 4 + i * 40;
      if (v.getUint32(o + 20, true) === 8) {
        const power = v.getFloat32(o + 36, true);
        if (power > lightPower) {
          lightPower = power;
          light = Array.from(new Float32Array(bytes.buffer, bytes.byteOffset + o, 4));
        }
      }
    }
    flashChanged ||= !!(previousPower || lightPower);
    gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuffer);
    if (spriteCount > spriteCapacity) {
      spriteCapacity = 2 ** Math.ceil(Math.log2(spriteCount));
      gl.bufferData(gl.ARRAY_BUFFER, spriteCapacity * 40, gl.STREAM_DRAW);
    }
    if (spriteCount) gl.bufferSubData(gl.ARRAY_BUFFER, 0, bytes, 4, spriteCount * 40);
  }
  function drawSprites(cam) {
    if (!spriteCount) return;
    gl.useProgram(sprite.prog);
    gl.uniformMatrix4fv(sprite.vp, false, cam.matrix);
    gl.uniform3fv(sprite.rightAxis, cam.right);
    gl.uniform3fv(sprite.upAxis, cam.up);
    gl.bindVertexArray(spriteVAO);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, spriteCount);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }
  const sky = program(skyVertex, skyFragment),
    clouds = program(cloudVertex, cloudFragment);
  const cloudVAO = gl.createVertexArray();
  gl.bindVertexArray(cloudVAO);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  const boxes = [];
  let seed = 1337;
  function random(limit) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return (seed >>> 8) % limit;
  }
  for (let cluster = 0; cluster < 32; cluster++) {
    const x = random(1024),
      z = random(1024),
      y = 110 + random(55);
    const width = 40 + random(34),
      depth = 22 + random(20);
    const tower = 4 + random(10),
      side = random(2) ? 1 : -1;
    const block = (dx, dy, dz, w, h, d) =>
      boxes.push(x + dx, y + dy, z + dz, w / 2, h / 2, d / 2, x, z);
    // Stagger the underside as well as the crown: from street level the
    // lower silhouette carries most of the shape of a cumulus bank.
    block(0, 0, 0, width, 8, depth);
    block(width * 0.36, 1, depth * 0.21, width * 0.58, 9, depth * 0.86);
    block(-width * 0.38, -1, -depth * 0.24, width * 0.4, 6, depth * 0.68);
    block(side * width * 0.19, -3, depth * 0.19, width * 0.45, 7, depth * 0.58);
    block(-width * 0.14, 7, depth * 0.04, width * 0.65, 16, depth * 0.84);
    block(side * width * 0.14, 12 + tower / 2, 0, width * 0.37, tower, depth * 0.58);
  }
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(boxes), gl.STATIC_DRAW);
  for (const [loc, count, offset] of [
    [0, 3, 0],
    [1, 3, 12],
    [2, 2, 24],
  ]) {
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, count, gl.FLOAT, false, 32, offset);
    gl.vertexAttribDivisor(loc, 1);
  }
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(
    gl.ARRAY_BUFFER,
    Float32Array.from({ length: 36 }, (_, i) => i),
    gl.STATIC_DRAW,
  );
  gl.enableVertexAttribArray(3);
  gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 4, 0);
  gl.bindVertexArray(null);
  const sun = camera([-56, 146, 140], unit([120, -140, -76]), 1, 91, 0);
  const sunlight = scale(sun.forward, -1);
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  function drawSky(cam) {
    const immersion = Math.min(1, cam.perspective / 0.65);
    gl.useProgram(sky.prog);
    gl.uniform3fv(sky.forward, cam.forward);
    gl.uniform3fv(sky.horizontal, scale(cam.right, cam.perspective * cam.aspect));
    gl.uniform3fv(sky.vertical, scale(cam.up, cam.perspective));
    gl.uniform3fv(sky.sunlight, sunlight);
    gl.uniform1f(sky.immersion, immersion);
    gl.depthMask(false);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true);
  }
  function drawClouds(cam, time) {
    gl.useProgram(clouds.prog);
    gl.uniform3fv(clouds.eye, cam.eye);
    gl.uniform3fv(clouds.sunlight, sunlight);
    gl.uniform1f(clouds.seconds, reduceMotion.matches ? 0 : time);
    gl.uniform1f(clouds.immersion, cam.perspective / 0.65);
    gl.uniformMatrix4fv(clouds.vp, false, cam.matrix);
    gl.bindVertexArray(cloudVAO);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 36, boxes.length / 8);
    gl.bindVertexArray(null);
  }

  const shadow = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, shadow);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 1536, 1536);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
  function sampleParams() {
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
      gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  }
  sampleParams();
  const fb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, shadow, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer(gl.NONE);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
    throw Error('Shadow framebuffer incomplete');
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const labels = document.createElement('canvas');
  labels.width = 512;
  labels.height = 192;
  const ctx = labels.getContext('2d');
  ctx.font = '900 57px sans-serif';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff';
  ['RAMSHOOT', 'WERK N°4', 'R-17'].forEach((label, i) =>
    ctx.fillText(label, 256, i * 64 + 34, 480),
  );
  const atlas = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, atlas);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, labels);
  sampleParams();

  const numbers = document.createElement('canvas');
  numbers.width = 6 * 64;
  numbers.height = 5 * 64;
  const ink = numbers.getContext('2d');
  ink.font = 'bold 42px sans-serif';
  ink.textAlign = 'center';
  ink.textBaseline = 'middle';
  ink.fillStyle = '#fff';
  for (let i = 0; i < 30; i++)
    ink.fillText(String(i + 1).padStart(2, '0'), (i % 6) * 64 + 32, Math.floor(i / 6) * 64 + 34);
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, numbers);
  sampleParams();
  gl.useProgram(actor.prog);
  gl.uniform1i(actor.numbers, 4);

  // Expand a greedy Quad8 only when its chunk changes. Ordinary indexed
  // triangles keep software WebGL implementations off the per-instance path.
  const chunks = new Map(),
    visible = [];
  const forwardIndices = [0, 1, 2, 0, 2, 3],
    reverseIndices = [0, 2, 1, 0, 3, 2];
  const shadowSize = 1536;
  // Only depth texels covered by an edited chunk can change. Redraw every
  // caster overlapping that rectangle, including untouched foreground chunks.
  let shadowRect = [0, 0, shadowSize, shadowSize];
  function shadowBounds(center) {
    const rel = sub(center, sun.eye),
      k = shadowSize / (2 * sun.ortho);
    const x = shadowSize / 2 + k * dot(rel, sun.right);
    const y = shadowSize / 2 + k * dot(rel, sun.up);
    const span = (axis) => 8 * k * (Math.abs(axis[0]) + Math.abs(axis[1]) + Math.abs(axis[2])) + 1;
    return [
      Math.max(0, Math.floor(x - span(sun.right))),
      Math.max(0, Math.floor(y - span(sun.up))),
      Math.min(shadowSize, Math.ceil(x + span(sun.right))),
      Math.min(shadowSize, Math.ceil(y + span(sun.up))),
    ];
  }
  let dirty = true,
    verts = new Uint16Array(0),
    indices = new Uint32Array(0);
  function chunk(id, bytes) {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const count = words.length / 2;
    if (count * 24 > verts.length) {
      verts = new Uint16Array(count * 32);
      indices = new Uint32Array(count * 8);
    }
    const cx = (id & 7) * 32,
      cy = (id >> 6) * 32,
      cz = ((id >> 3) & 7) * 32;
    let c = chunks.get(id);
    if (!c) {
      if (!count) return;
      c = {
        vao: gl.createVertexArray(),
        vertices: gl.createBuffer(),
        indices: gl.createBuffer(),
        capacity: 0,
        center: [cx / 2 + 8, cy / 2 + 8, cz / 2 + 8],
      };
      c.shadowBounds = shadowBounds(c.center);
      chunks.set(id, c);
      gl.bindVertexArray(c.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, c.vertices);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, c.indices);
      for (let loc = 0; loc < 2; loc++) {
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribIPointer(loc, 3, gl.UNSIGNED_SHORT, 12, loc * 6);
      }
    }
    for (let q = 0; q < count; q++) {
      const a = words[q * 2],
        b = words[q * 2 + 1],
        dir = (a >> 25) & 7,
        w = ((a >> 15) & 31) + 1,
        h = ((a >> 20) & 31) + 1;
      const x = cx + (a & 31),
        y = cy + ((a >> 5) & 31),
        z = cz + ((a >> 10) & 31);
      for (let k = 0; k < 4; k++) {
        const u = k === 1 || k === 2 ? w : 0,
          v = k >= 2 ? h : 0,
          i = q * 24 + k * 6;
        verts[i] = x + (dir === 2 ? 1 : dir === 3 ? 0 : dir === 5 ? w - u : u);
        verts[i + 1] = y + (dir === 0 ? 1 : dir === 1 ? 0 : v);
        verts[i + 2] =
          z +
          (dir === 0
            ? v
            : dir === 1
              ? h - v
              : dir === 2
                ? u
                : dir === 3
                  ? w - u
                  : dir === 4
                    ? 1
                    : 0);
        verts[i + 3] = dir;
        verts[i + 4] = (b >> 8) & 4095;
        verts[i + 5] = (b >> (k * 2)) & 3;
      }
      const flip = (b & 3) + ((b >> 4) & 3) < ((b >> 2) & 3) + ((b >> 6) & 3) ? 1 : 0;
      for (let t = 0; t < 6; t++)
        indices[q * 6 + t] = q * 4 + (((dir < 4 ? reverseIndices : forwardIndices)[t] + flip) & 3);
    }
    if (!count && !c.count) return;
    c.count = count * 6;
    if (count) {
      gl.bindVertexArray(c.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, c.vertices);
      if (count > c.capacity) {
        c.capacity = 2 ** Math.ceil(Math.log2(count));
        gl.bufferData(gl.ARRAY_BUFFER, c.capacity * 48, gl.DYNAMIC_DRAW);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, c.capacity * 24, gl.DYNAMIC_DRAW);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, verts, 0, count * 24);
      gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, indices, 0, c.count);
    }
    const bounds = c.shadowBounds;
    if (!dirty) shadowRect = bounds.slice();
    else {
      shadowRect[0] = Math.min(shadowRect[0], bounds[0]);
      shadowRect[1] = Math.min(shadowRect[1], bounds[1]);
      shadowRect[2] = Math.max(shadowRect[2], bounds[2]);
      shadowRect[3] = Math.max(shadowRect[3], bounds[3]);
    }
    dirty = true;
  }
  const actorVAO = gl.createVertexArray(),
    spans = new Map();
  let instances, joints, rootRows, instanceView, previousRoots, poseAt, poseInterval;
  const blendedRoot = new Float32Array(12);
  function geometry(body) {
    const v = new DataView(body.buffer, body.byteOffset),
      vb = v.getUint32(0, true);
    const ib = v.getUint32(4 + vb, true),
      end = 8 + vb + ib;
    gl.bindVertexArray(actorVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, body.subarray(4, 4 + vb), gl.STATIC_DRAW);
    for (const [location, offset] of [
      [0, 0],
      [1, 12],
    ]) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, 3, gl.FLOAT, false, 32, offset);
    }
    gl.enableVertexAttribArray(2);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 32, 24);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, 32, 28);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, body.subarray(vb + 8, end), gl.STATIC_DRAW);
    spans.set(0, [v.getUint32(end, true), v.getUint32(end + 4, true)]);
    spans.set(13, [v.getUint32(end + 8, true), v.getUint32(end + 12, true)]);
    [4, 10, 16, 1, 2, 3].forEach((id, i) =>
      spans.set(id, [v.getUint32(end + 20 + i * 8, true), v.getUint32(end + 24 + i * 8, true)]),
    );
  }
  function patrol(bytes, now, blendRubble) {
    previousRoots = blendRubble ? rootRows : null;
    poseInterval = Math.max(1, Math.min(120, now - poseAt));
    poseAt = now;
    const v = new DataView(bytes.buffer, bytes.byteOffset),
      n = v.getUint32(0, true);
    instances = bytes.subarray(4, 4 + n);
    rootRows = new Float32Array(bytes.buffer, instances.byteOffset, n / 4);
    instanceView = new DataView(bytes.buffer, instances.byteOffset, n);
    joints = new Float32Array(bytes.buffer, bytes.byteOffset + 8 + n, v.getUint32(4 + n, true) / 4);
  }
  function setup(p, cam, time) {
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.vp, false, cam.matrix);
    gl.uniformMatrix4fv(p.sunVP, false, sun.matrix);
    gl.uniform3fv(p.eye, cam.eye);
    gl.uniform3fv(p.sunlight, sunlight);
    gl.uniform1f(p.immersion, cam.perspective / 0.65);
    gl.uniform1f(p.seconds, time);
    gl.uniform4fv(p.flash, light);
    gl.uniform1f(p.flashPower, lightPower);
    gl.uniform1i(p.shadows, 0);
    gl.uniform1i(p.lettering, 1);
  }
  function drawQuads(cam, depth, t) {
    if (depth) {
      gl.useProgram(depthPass.prog);
      gl.uniformMatrix4fv(depthPass.vp, false, cam.matrix);
    } else setup(quads, cam, t);
    gl.enable(gl.CULL_FACE);
    visible.length = 0;
    for (const c of chunks.values()) {
      if (!c.count) continue;
      if (
        depth &&
        (c.shadowBounds[2] <= shadowRect[0] ||
          c.shadowBounds[0] >= shadowRect[2] ||
          c.shadowBounds[3] <= shadowRect[1] ||
          c.shadowBounds[1] >= shadowRect[3])
      )
        continue;
      const x = c.center[0] - cam.eye[0],
        y = c.center[1] - cam.eye[1],
        z = c.center[2] - cam.eye[2];
      const distance = x * cam.forward[0] + y * cam.forward[1] + z * cam.forward[2];
      // A 16 m chunk fits inside a 14 m sphere. Include the furthest
      // projected corner at the edge of the perspective frustum.
      const halfHeight = cam.ortho + cam.perspective * (distance + 14);
      if (
        distance < -14 ||
        Math.abs(x * cam.right[0] + y * cam.right[1] + z * cam.right[2]) >
          halfHeight * cam.aspect + 14 ||
        Math.abs(x * cam.up[0] + y * cam.up[1] + z * cam.up[2]) > halfHeight + 14
      )
        continue;
      c.distance = distance;
      visible.push(c);
    }
    visible.sort((a, b) => a.distance - b.distance);
    for (const c of visible) {
      gl.bindVertexArray(c.vao);
      gl.drawElements(gl.TRIANGLES, c.count, gl.UNSIGNED_INT, 0);
    }
    gl.disable(gl.CULL_FACE);
  }
  function drawActors(cam, t, held) {
    if (!instances) return;
    const meshProgram = held ? viewmodel : actor;
    setup(meshProgram, cam, t);
    gl.uniform1i(meshProgram.held, held);
    gl.bindVertexArray(actorVAO);
    const v = instanceView;
    const poseBlend = Math.min(1, (performance.now() - poseAt) / poseInterval);
    for (let i = 0; i < instances.length; i += 96) {
      const id = v.getUint32(i + 64, true);
      if ((id === 4 || id === 10) !== held) continue;
      const start = i / 4;
      if (
        id === 16 &&
        previousRoots &&
        start + 24 <= previousRoots.length &&
        previousRoots[start + 18] === rootRows[start + 18] &&
        poseBlend < 1
      ) {
        // Consecutive rigid poses differ by one or two fixed steps. Rebuild an
        // orthonormal basis after blending so a tumbling cube retains its size.
        for (let k = 0; k < 12; k++)
          blendedRoot[k] =
            previousRoots[start + k] + poseBlend * (rootRows[start + k] - previousRoots[start + k]);
        const r = blendedRoot;
        const x = Math.hypot(r[0], r[1], r[2]);
        r[0] /= x;
        r[1] /= x;
        r[2] /= x;
        const d = r[0] * r[4] + r[1] * r[5] + r[2] * r[6];
        r[4] -= d * r[0];
        r[5] -= d * r[1];
        r[6] -= d * r[2];
        const y = Math.hypot(r[4], r[5], r[6]);
        r[4] /= y;
        r[5] /= y;
        r[6] /= y;
        r[8] = r[1] * r[6] - r[2] * r[5];
        r[9] = r[2] * r[4] - r[0] * r[6];
        r[10] = r[0] * r[5] - r[1] * r[4];
        gl.uniform4fv(meshProgram.root, r);
      } else gl.uniform4fv(meshProgram.root, rootRows, start, 12);
      const base = v.getUint32(i + 68, true) * 12,
        count = v.getUint32(i + 76, true) * 12;
      gl.uniform4fv(meshProgram.joint, joints, base, count);
      gl.uniform3f(
        meshProgram.primary,
        instances[i + 48] / 255,
        instances[i + 49] / 255,
        instances[i + 50] / 255,
      );
      gl.uniform3f(
        meshProgram.accent,
        instances[i + 52] / 255,
        instances[i + 53] / 255,
        instances[i + 54] / 255,
      );
      if (!held) gl.uniform1i(actor.number, instances[i + 60]);
      const [first, length] = spans.get(id);
      gl.drawElements(gl.TRIANGLES, length, gl.UNSIGNED_SHORT, first * 2);
    }
  }
  // Cache the static color and depth together. Water and moving rigs still
  // depth-test against the same surface between mouse or destruction events.
  const restore = program(cacheVertex, cacheFragment);
  const still = {
    fb: gl.createFramebuffer(),
    color: gl.createTexture(),
    depth: gl.createTexture(),
  };
  gl.useProgram(restore.prog);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, still.color);
  gl.uniform1i(restore.terrainColor, 2);
  gl.activeTexture(gl.TEXTURE0);
  const clipped = [quads, plane, actor, clouds, sprite];
  for (const p of clipped) {
    gl.useProgram(p.prog);
    gl.uniform1i(p.terrainDepth, 3);
  }
  let clipping = false;
  function clipToTerrain(enabled) {
    if (clipping === enabled) return;
    clipping = enabled;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, enabled ? still.depth : null);
    gl.activeTexture(gl.TEXTURE0);
    for (const p of clipped) {
      gl.useProgram(p.prog);
      gl.uniform1i(p.useTerrainDepth, enabled);
    }
  }
  let flashChanged = false,
    cachedLight;
  function lightBounds(cam, source) {
    const [x, y, z, r] = source,
      m = cam.matrix,
      k = height / (2 * cam.ortho);
    const px = width / 2 + ((m[0] * x + m[4] * y + m[8] * z + m[12]) * width) / (2 * cam.ortho);
    const py = height / 2 + (m[1] * x + m[5] * y + m[9] * z + m[13]) * k;
    return [
      Math.floor(px - r * k) - 1,
      Math.floor(py - r * k) - 1,
      Math.ceil(px + r * k) + 1,
      Math.ceil(py + r * k) + 1,
    ];
  }
  let width = 0,
    height = 0,
    previous;
  gl.enable(gl.DEPTH_TEST);
  function draw(cam, time, moving) {
    gl.activeTexture(gl.TEXTURE0);
    if (dirty) {
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, shadowSize, shadowSize);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(
        shadowRect[0],
        shadowRect[1],
        shadowRect[2] - shadowRect[0],
        shadowRect[3] - shadowRect[1],
      );
      gl.clear(gl.DEPTH_BUFFER_BIT);
      drawQuads(sun, true, time);
      gl.disable(gl.SCISSOR_TEST);
      dirty = false;
      previous = null;
    }
    if (width !== canvas.width || height !== canvas.height) {
      width = canvas.width;
      height = canvas.height;
      gl.bindFramebuffer(gl.FRAMEBUFFER, still.fb);
      for (const [texture, format, type, data, attachment] of [
        [still.color, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.COLOR_ATTACHMENT0],
        [
          still.depth,
          gl.DEPTH_COMPONENT24,
          gl.DEPTH_COMPONENT,
          gl.UNSIGNED_INT,
          gl.DEPTH_ATTACHMENT,
        ],
      ]) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, type, data, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
      }
      previous = null;
    }
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.viewport(0, 0, width, height);
    const redraw =
      moving ||
      !previous ||
      (previous !== cam.matrix && cam.matrix.some((v, i) => previous[i] !== v));
    if (redraw || flashChanged) {
      clipToTerrain(false);
      // Only repaint the old and new light footprints on a stationary model.
      const partial = !redraw && !cam.perspective;
      if (partial) {
        const a = lightBounds(cam, cachedLight || light),
          b = lightBounds(cam, lightPower ? light : cachedLight || light);
        const x = Math.min(a[0], b[0]),
          y = Math.min(a[1], b[1]);
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(x, y, Math.max(a[2], b[2]) - x, Math.max(a[3], b[3]) - y);
      }
      // A moving camera needs every surface this frame. Render straight
      // into the back buffer to avoid copying two full-size attachments.
      gl.bindFramebuffer(gl.FRAMEBUFFER, moving ? null : still.fb);
      gl.clearColor(248 / 255, 241 / 255, 229 / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawQuads(cam, false, time);
      gl.bindVertexArray(null);
      setup(plane, cam, time);
      gl.uniform1i(plane.water, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (cam.perspective > 0) drawSky(cam);
      if (partial) gl.disable(gl.SCISSOR_TEST);
      cachedLight = lightPower ? light : null;
      flashChanged = false;
      previous = moving ? null : cam.matrix;
    }
    if (!moving) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      // Moving fragments consult the retained terrain depth at their own
      // pixels. Only the cached color needs to cover the full viewport.
      clipToTerrain(true);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.useProgram(restore.prog);
      gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(null);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
    }
    gl.bindVertexArray(null);
    setup(plane, cam, time);
    gl.uniform1i(plane.water, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (cam.perspective > 0) drawClouds(cam, time);
    drawActors(cam, time, false);
    drawSprites(cam);
    if (cam.perspective > 0.63) {
      gl.depthRange(0, 0.015);
      drawActors(camera([0, 0, 0], [0, 0, -1], cam.aspect, 0, 0.65), time, true);
      gl.depthRange(0, 1);
    }
  }
  // Compile the instanced sprite pipeline during loading, before the first rocket.
  const warmup = new Uint32Array(11);
  warmup[0] = 1;
  warmup[6] = 8; // the light record is clipped outside the viewport by spriteVertex
  effects(new Uint8Array(warmup.buffer));
  drawSprites(sun);
  spriteCount = 0;
  return { geometry, patrol, effects, chunk, draw };
}
