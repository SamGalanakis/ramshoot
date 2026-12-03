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
  function program(vertex, fragment = frag) {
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
  const quads = program(quadVertex),
    actor = program(actorVertex),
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
  let spriteCount = 0,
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
    if (previousPower || lightPower) previous = null;
    gl.bindBuffer(gl.ARRAY_BUFFER, spriteBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, bytes.subarray(4), gl.STREAM_DRAW);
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
  const sun = camera([-56, 146, 140], unit([120, -140, -76]), 1, 91, 0);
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

  // Expand a greedy Quad8 only when its chunk changes. Ordinary indexed
  // triangles keep software WebGL implementations off the per-instance path.
  const chunks = new Map(),
    quadVAO = gl.createVertexArray();
  gl.bindVertexArray(quadVAO);
  const quadBuffer = gl.createBuffer(),
    quadIndices = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quadIndices);
  for (const [location, offset] of [
    [0, 0],
    [1, 6],
  ]) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribIPointer(location, 3, gl.UNSIGNED_SHORT, 12, offset);
  }
  let dirty = true;
  function chunk(id, bytes) {
    const words = new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
    const count = words.length / 2,
      verts = new Uint16Array(count * 24),
      indices = new Uint32Array(count * 6);
    const cx = (id & 7) * 32,
      cy = (id >> 6) * 32,
      cz = ((id >> 3) & 7) * 32;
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
        indices[q * 6 + t] =
          q * 4 + (((dir < 4 ? [0, 2, 1, 0, 3, 2] : [0, 1, 2, 0, 2, 3])[t] + flip) & 3);
    }
    chunks.set(id, { verts, indices, center: [cx * 0.5 + 8, cy * 0.5 + 8, cz * 0.5 + 8] });
    dirty = true;
  }
  function uploadChunks() {
    let nv = 0,
      ni = 0;
    for (const c of chunks.values()) {
      nv += c.verts.length;
      ni += c.indices.length;
    }
    const verts = new Uint16Array(nv),
      ids = new Uint32Array(ni);
    let v = 0,
      i = 0;
    for (const c of chunks.values()) {
      verts.set(c.verts, v);
      c.offset = i * 4;
      for (const index of c.indices) ids[i++] = index + v / 6;
      v += c.verts.length;
    }
    gl.bindVertexArray(quadVAO);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.DYNAMIC_DRAW);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ids, gl.DYNAMIC_DRAW);
  }
  const actorVAO = gl.createVertexArray(),
    spans = new Map();
  let instances, joints;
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
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, body.subarray(vb + 8, end), gl.STATIC_DRAW);
    spans.set(0, [v.getUint32(end, true), v.getUint32(end + 4, true)]);
    spans.set(13, [v.getUint32(end + 8, true), v.getUint32(end + 12, true)]);
    [4, 10, 16].forEach((id, i) =>
      spans.set(id, [v.getUint32(end + 20 + i * 8, true), v.getUint32(end + 24 + i * 8, true)]),
    );
  }
  function patrol(bytes) {
    const v = new DataView(bytes.buffer, bytes.byteOffset),
      n = v.getUint32(0, true);
    instances = bytes.slice(4, 4 + n);
    joints = new Float32Array(bytes.buffer, bytes.byteOffset + 8 + n, v.getUint32(4 + n, true) / 4);
  }
  function setup(p, cam, depth, time) {
    gl.useProgram(p.prog);
    gl.uniformMatrix4fv(p.vp, false, cam.matrix);
    gl.uniformMatrix4fv(p.sunVP, false, sun.matrix);
    gl.uniform3fv(p.eye, cam.eye);
    gl.uniform1i(p.depthOnly, depth);
    gl.uniform1f(p.seconds, time);
    gl.uniform4fv(p.flash, light);
    gl.uniform1f(p.flashPower, lightPower);
    gl.uniform1i(p.shadows, 0);
    gl.uniform1i(p.lettering, 1);
  }
  function drawQuads(cam, depth, t) {
    setup(quads, cam, depth, t);
    gl.bindVertexArray(quadVAO);
    gl.enable(gl.CULL_FACE);
    const visible = [];
    for (const c of chunks.values()) {
      if (!c.indices.length) continue;
      const offset = sub(c.center, cam.eye),
        distance = dot(offset, cam.forward);
      // A 16 m chunk fits inside a 14 m sphere. Include the furthest
      // projected corner at the edge of the perspective frustum.
      const halfHeight = cam.ortho + cam.perspective * (distance + 14);
      if (
        distance < -14 ||
        Math.abs(dot(offset, cam.right)) > halfHeight * cam.aspect + 14 ||
        Math.abs(dot(offset, cam.up)) > halfHeight + 14
      )
        continue;
      visible.push([distance, c]);
    }
    visible.sort((a, b) => a[0] - b[0]);
    for (const [, c] of visible)
      gl.drawElements(gl.TRIANGLES, c.indices.length, gl.UNSIGNED_INT, c.offset);
    gl.disable(gl.CULL_FACE);
  }
  function drawActors(cam, t, held) {
    if (!instances) return;
    setup(actor, cam, false, t);
    gl.uniform1i(actor.held, held);
    gl.bindVertexArray(actorVAO);
    const v = new DataView(instances.buffer, instances.byteOffset);
    for (let i = 0; i < instances.length; i += 96) {
      const id = v.getUint32(i + 64, true);
      if ((id === 4 || id === 10) !== held) continue;
      gl.uniform4fv(actor.root, new Float32Array(instances.buffer, instances.byteOffset + i, 12));
      const base = v.getUint32(i + 68, true) * 12,
        count = v.getUint32(i + 76, true) * 12;
      gl.uniform4fv(actor.joint, joints.subarray(base, base + count));
      for (const [loc, off] of [
        [actor.primary, 48],
        [actor.accent, 52],
      ])
        gl.uniform3fv(
          loc,
          Array.from(instances.subarray(i + off, i + off + 3), (x) => x / 255),
        );
      const [first, length] = spans.get(v.getUint32(i + 64, true));
      gl.drawElements(gl.TRIANGLES, length, gl.UNSIGNED_SHORT, first * 2);
    }
  }
  // Cache the static color and depth together. Water and moving rigs still
  // depth-test against the same surface between mouse or destruction events.
  const target = () => ({
    fb: gl.createFramebuffer(),
    color: gl.createRenderbuffer(),
    depth: gl.createRenderbuffer(),
  });
  const still = target(),
    animated = target();
  let width = 0,
    height = 0,
    previous;
  gl.enable(gl.DEPTH_TEST);
  function draw(cam, time, moving) {
    gl.activeTexture(gl.TEXTURE0);
    if (dirty) {
      uploadChunks();
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, 1536, 1536);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      drawQuads(sun, true, time);
      dirty = false;
      previous = null;
    }
    if (width !== canvas.width || height !== canvas.height) {
      width = canvas.width;
      height = canvas.height;
      for (const { fb, color, depth } of [still, animated]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        for (const [buffer, format, attachment] of [
          [color, gl.RGBA8, gl.COLOR_ATTACHMENT0],
          [depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT],
        ]) {
          gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
          gl.renderbufferStorage(gl.RENDERBUFFER, format, width, height);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
        }
      }
      previous = null;
    }
    gl.bindTexture(gl.TEXTURE_2D, shadow);
    gl.viewport(0, 0, width, height);
    if (moving || !previous || cam.matrix.some((v, i) => previous[i] !== v)) {
      // A moving camera needs every surface this frame. Render straight
      // into the back buffer to avoid copying two full-size attachments.
      gl.bindFramebuffer(gl.FRAMEBUFFER, moving ? null : still.fb);
      gl.clearColor(244 / 255, 240 / 255, 232 / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      drawQuads(cam, false, time);
      gl.bindVertexArray(null);
      setup(plane, cam, false, time);
      gl.uniform1i(plane.water, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      previous = moving ? null : cam.matrix;
    }
    if (!moving) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, still.fb);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, animated.fb);
      gl.blitFramebuffer(
        0,
        0,
        width,
        height,
        0,
        0,
        width,
        height,
        gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
        gl.NEAREST,
      );
    }
    gl.bindVertexArray(null);
    setup(plane, cam, false, time);
    gl.uniform1i(plane.water, 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    drawActors(cam, time, false);
    drawSprites(cam);
    if (cam.perspective > 0.63) {
      gl.depthRange(0, 0.015);
      drawActors(camera([0, 0, 0], [0, 0, -1], cam.aspect, 0, 0.65), time, true);
      gl.depthRange(0, 1);
    }
    if (moving) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, animated.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }
  return { geometry, patrol, effects, chunk, draw };
}
