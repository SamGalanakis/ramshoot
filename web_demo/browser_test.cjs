// Run against a local server_app with Playwright available on NODE_PATH.
// node web_demo/browser_test.cjs http://127.0.0.1:8080 /tmp/ramshoot-web-14013b
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

// Playwright's Node request client does not inherit Chromium's TLS host mapping.
function fetchScript(route) {
  const local = process.env.RAMSHOOT_TEST_BACKEND;
  const path = new URL(route.request().url()).pathname;
  return route.fetch(local ? { url: new URL(path, local).href } : {});
}

// Observe the same codec results the renderer consumes. Capture an animation
// frame after it is drawn so screenshot latency cannot miss a 55 ms flash.
function instrument() {
  const proof = (window.proof = {
    down: 0,
    poses: [],
    sounds: [],
    played: [],
    shotTimes: [],
    flight: 0,
    kinds: [],
    freeze: null,
    held: null,
  });
  const play = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    if (this.buffer) proof.played.push(this.buffer.length);
    return play.apply(this, args);
  };
  function observe(name, v) {
    if (name === 'init') {
      proof.shotTimes = [];
      proof.blasts = 0;
      proof.blastTime = 0;
    }
    if (name === 'player') {
      if (v.getUint32(24, true) > proof.shotTimes.length)
        proof.shotTimes.push(v.getFloat32(52, true));
      if (v.getUint32(32, true) > proof.blasts) {
        proof.blasts = v.getUint32(32, true);
        proof.blastTime = v.getFloat32(52, true);
      }
      if (v.getUint32(44, true)) proof.flight++;
    }
    if (name === 'scene') {
      const t = v.getFloat32(0, true),
        n = v.getUint32(28, true);
      proof.ads = v.getFloat32(16, true);
      const previousDown = proof.down;
      proof.down = Array.from({ length: n }, (_, i) => v.getUint32(48 + i * 20, true)).reduce(
        (a, b) => a + b,
        0,
      );
      if (!previousDown && proof.down) proof.downAt = t;
      if (previousDown && !proof.down) proof.respawnAt = t;
      const off = 32 + n * 20,
        count = v.getUint32(off, true);
      if (count > 0 && proof.poses.length < 1500) {
        // A blast can leave the first fragment supported. Track every body's
        // translation, velocity and rotation in the same fixed-step snapshots.
        const pieces = Array.from({ length: count }, (_, piece) =>
          Array.from({ length: 10 }, (_, i) => v.getFloat32(off + 4 + piece * 44 + i * 4, true)),
        );
        proof.poses.push({ t, pieces });
      }
    }
    if (name === 'effects') {
      proof.kinds = Array.from({ length: v.getUint32(0, true) }, (_, i) =>
        v.getUint32(4 + i * 40 + 20, true),
      );
    }
  }
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', (event) => {
        const { data } = event;
        if (data.proofScene) {
          observe('scene', new DataView(data.proofScene.buffer));
          event.stopImmediatePropagation();
          return;
        }
        if (data.sounds) {
          data.sounds.forEach((bytes, cue) => {
            const floats = new Float32Array(bytes.buffer, 4);
            proof.sounds.push({
              cue,
              frames: floats.length / 2,
              peak: floats.reduce((a, x) => Math.max(a, Math.abs(x)), 0),
            });
          });
        }
        if (!data.states) observe('init');
        for (const bytes of data.states || []) observe('player', new DataView(bytes.buffer));
        if (data.scene) observe('scene', new DataView(data.scene.buffer));
        if (data.effects) observe('effects', new DataView(data.effects.buffer));
      });
    }
  };
  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (cb) =>
    raf((now) => {
      const d = document.getElementById('stage')?.dataset;
      const capture =
        cb.name === 'frame' &&
        ((proof.freeze === 'ar' &&
          Number(d.seconds) - proof.shotTimes.at(-1) >= 0.02 &&
          Number(d.hits) > 0 &&
          proof.kinds.includes(0) &&
          proof.kinds.includes(1)) ||
          (proof.freeze === 'rpg' &&
            Number(d.impacts) > 0 &&
            Number(d.rubble) > 0 &&
            proof.kinds.includes(4) &&
            proof.kinds.includes(8) &&
            proof.poses.length > 0 &&
            Number(d.seconds) - proof.blastTime >= 0.14));
      if (capture) {
        proof.freeze = null;
        proof.held = () => {
          proof.held = null;
          raf(cb);
        };
      } else cb(now);
    });
}

async function frameRate(page) {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const times = [];
        function sample(now) {
          times.push(now);
          if (times.length < 121) requestAnimationFrame(sample);
          else resolve(Math.round(1200000 / (times.at(-1) - times[0])) / 10);
        }
        requestAnimationFrame(sample);
      }),
  );
}

// Wrap the shipped module's render functions in the test page only. Query GPU
// elapsed time asynchronously so measuring a pass doesn't serialize the frame.
async function profileBlasts(page, url, directory) {
  await page.addInitScript(() => {
    const rows = [],
      pending = [];
    let frame,
      previous,
      enabled = false,
      gl,
      timer;
    let between = {},
      simulation,
      resolvedImpact = 0;
    const uploaded = new Map();
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        simulation = this;
        this.addEventListener('message', ({ data }) => {
          for (const state of data.states || []) resolvedImpact = new Uint32Array(state.buffer)[8];
          if (!data.more) profile.settledImpact = resolvedImpact;
          if (enabled && data.timings)
            for (const [k, v] of Object.entries(data.timings)) between[k] = (between[k] || 0) + v;
        });
      }
    };
    function add(key, value) {
      frame[key] = (frame[key] || 0) + value;
    }
    window.profile = {
      rows,
      get hasWorker() {
        return !!simulation;
      },
      checkMeshes() {
        const { port1, port2 } = new MessageChannel();
        return new Promise((resolve) => {
          port1.onmessage = ({ data }) => {
            const mismatches = [];
            for (const [id, bytes] of data) {
              const actual = uploaded.get(id),
                expected = bytes.subarray(4);
              if (
                !actual ||
                actual.length !== expected.length ||
                expected.some((x, i) => x !== actual[i])
              )
                mismatches.push(id);
            }
            port1.close();
            resolve({ count: data.length, mismatches });
          };
          simulation.postMessage({ audit: port2 }, [port2]);
        });
      },
      start() {
        enabled = true;
      },
      stop() {
        enabled = false;
      },
      watch(name, fn) {
        return function (...args) {
          if (name === 'chunk') uploaded.set(args[0], args[1]);
          if (!frame) {
            if (enabled && name === 'wasm' && args[0] === 'blast_ray') {
              const start = performance.now(),
                result = fn.apply(this, args);
              between.blast_ray = performance.now() - start;
              return result;
            }
            return fn.apply(this, args);
          }
          let key = name;
          if (key === 'wasm') key = args[0];
          if (key === 'drawQuads') key = args[1] ? 'shadow' : 'terrain';
          const gpu = timer && ['shadow', 'terrain', 'drawActors', 'drawSprites'].includes(key);
          const query = gpu && gl.createQuery();
          if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
          const start = performance.now();
          const result = fn.apply(this, args);
          add(key, performance.now() - start);
          if (key === 'mesh') add('chunks', 1);
          if (key === 'bufferData' || key === 'bufferSubData') {
            const data = args[key === 'bufferData' ? 1 : 2];
            add(
              'uploadBytes',
              typeof data === 'number'
                ? data
                : args.length === 5
                  ? args[4] * data.BYTES_PER_ELEMENT
                  : data.byteLength,
            );
          }
          if (query) {
            gl.endQuery(timer.TIME_ELAPSED_EXT);
            pending.push({ query, frame, key });
          }
          return result;
        };
      },
      attach(context) {
        gl = context;
        timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        for (const key of [
          'bufferData',
          'bufferSubData',
          'createVertexArray',
          'drawElements',
          'drawArraysInstanced',
        ])
          gl[key] = this.watch(key, gl[key]);
      },
      collect() {
        for (let i = pending.length - 1; i >= 0; i--) {
          const { frame: row, key, query } = pending[i];
          if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) continue;
          if (!gl.getParameter(timer.GPU_DISJOINT_EXT))
            row[key + 'GPU'] =
              (row[key + 'GPU'] || 0) + gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6;
          gl.deleteQuery(query);
          pending.splice(i, 1);
        }
        return pending.length;
      },
    };
    const raf = requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) =>
      raf((time) => {
        if (cb.name !== 'frame' || !enabled) return cb(time);
        if (previous) previous.interval = time - previous.time;
        frame = {
          time,
          impact: Number(document.querySelector('#stage').dataset.impacts),
        };
        Object.assign(frame, between);
        between = {};
        rows.push(frame);
        const start = performance.now();
        cb(time);
        frame.cpu = performance.now() - start;
        previous = frame;
        frame = null;
      });
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.context().route('**/demo/simulation.js', async (route) => {
    const response = await fetchScript(route);
    let script = await response.text();
    script = script.replace(
      '  return { call, close:',
      `
      return { call: (name, ...args) => {
        const start = performance.now(), result = call(name, ...args);
        metrics[name] = (metrics[name] || 0) + performance.now() - start;
        if (name === 'mesh') metrics.chunks = (metrics.chunks || 0) + 1;
        return result;
      }, close:`,
    );
    script = script.replace(
      'async function simulate(data) {',
      `
      async function simulate(data) {
        if (data.audit) {
          const all = Array.from({length: 128}, (_, id) => mesh(id));
          data.audit.postMessage(all, all.map(m => m[1].buffer));
          data.audit.close(); return;
        }`,
    );
    script =
      `let metrics = {};
       const deliver = self.postMessage.bind(self);
       self.postMessage = (data, buffers) => {
         data.timings = metrics; metrics = {}; deliver(data, buffers);
       };\n` + script;
    await route.fulfill({ response, body: script });
  });
  await page.route('**/demo/app.js', async (route) => {
    const response = await fetchScript(route);
    let script = await response.text();
    script = script.replace(
      '  return { geometry, patrol, effects, chunk, draw };',
      [
        'profile.attach(gl);',
        ...['chunk', 'drawQuads', 'drawActors', 'drawSprites', 'draw'].map(
          (n) => n + ' = profile.watch("' + n + '", ' + n + ');',
        ),
        '  return { geometry, patrol, effects, chunk, draw };',
      ].join('\n'),
    );
    script = script.replace(
      'return { call, close:',
      "return { call: profile.watch('wasm', call), close:",
    );
    await route.fulfill({ response, body: script });
  });
  await page.goto(url);
  await page
    .waitForFunction(() => document.querySelector('#stage').dataset.ready)
    .catch(async (e) => {
      throw Error([e.message, await page.locator('#loading').textContent(), ...errors].join('\n'));
    });
  await frameRate(page);
  await page.evaluate(() => profile.start());
  for (const [i, [key, dx, dy]] of [
    ['A3', 0, 16],
    ['B-2', 0, 12],
    ['R-17', 0, 7],
    ['S-6', 0, 10],
    ['A3', -12, 14],
  ].entries()) {
    const b = await page.locator('[data-key="' + key + '"]').boundingBox();
    await page.mouse.click(Math.round(b.x + b.width / 2 + dx), Math.round(b.y + b.height + dy));
    await page.waitForFunction(
      (n) => Number(document.querySelector('#stage').dataset.impacts) === n,
      i + 1,
    );
  }
  await page.waitForFunction(() => !profile.hasWorker || profile.settledImpact === 5);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        let n = 0;
        function settle() {
          if (++n === 5) {
            profile.stop();
            resolve();
          } else requestAnimationFrame(settle);
        }
        requestAnimationFrame(settle);
      }),
  );
  await page.screenshot({
    path: path.join(directory, '01-iso-after-blasts.png'),
  });
  await page.waitForFunction(() => profile.collect() === 0);
  const meshes = await page.evaluate(() => profile.hasWorker && profile.checkMeshes());
  if (meshes) assert.deepEqual(meshes, { count: 128, mismatches: [] });
  const glError = await page
    .locator('#model')
    .evaluate((node) => node.getContext('webgl2').getError());
  assert.equal(glError, 0);
  const rows = await page.evaluate(() => profile.rows);
  assert.ok(rows.some((row) => row.chunks > 0) && rows.some((row) => row.impact === 5));
  assert.deepEqual(errors, []);
  const worst = rows.reduce((a, b) => (a.cpu > b.cpu ? a : b));
  const maxima = Object.fromEntries(
    [...new Set(rows.flatMap(Object.keys))].map((k) => [
      k,
      Math.max(...rows.map((r) => r[k] || 0)),
    ]),
  );
  await fs.writeFile(
    path.join(directory, 'isometric-profile.json'),
    JSON.stringify({ worst, maxima, meshes, glError, rows }, null, 2),
  );
  console.log(JSON.stringify({ worst, maxima, meshes, glError }));
  assert.ok(
    worst.cpu <= Math.min(10, Number(process.env.MAX_BLAST_CPU_MS || 10)),
    'worst blast frame CPU ' + worst.cpu,
  );
  assert.ok(maxima.interval < 100, 'blast presentation interval ' + maxima.interval);
}

async function verify(page, url, directory) {
  const errors = [],
    routes = {};
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    routes[new URL(response.url()).pathname] = [
      response.status(),
      response.headers()['content-type'],
    ];
  });
  const canvas = page.locator('#model');
  await page.addInitScript(instrument);
  await page.context().route('**/demo/simulation.js', async (route) => {
    const response = await fetchScript(route);
    const script = (await response.text()).replace(
      '  const pose = scene &&',
      '  if (scene) self.postMessage({proofScene: scene});\n  const pose = scene &&',
    );
    await route.fulfill({ response, body: script });
  });
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById('stage').dataset.ready === 'true');
  await page.waitForFunction(() => document.getElementById('wake').dataset.online === 'true');
  const state = () => page.locator('#stage').evaluate((node) => ({ ...node.dataset }));
  const screenshot = (name) => page.screenshot({ path: path.join(directory, name) });
  assert.ok(!routes['/demo/theme.ogg'], 'music loads after the first gesture');
  const isometricFps = await frameRate(page);
  // Compare the same piece of warehouse roof before and after the hit. No
  // animated actors or canal surface pass through this part of the frame.
  const badge = await page.locator('[data-key="A3"]').boundingBox();
  const x = Math.round(badge.x + badge.width / 2),
    y = Math.round(badge.y + badge.height + 16);
  const clip = { x: x - 10, y: y - 10, width: 20, height: 20 };
  const crop = async () => (await page.screenshot({ clip })).toString('base64');
  const before = await crop();
  await page.mouse.click(x, y);
  await page.waitForFunction(() => Number(document.getElementById('stage').dataset.carved) > 0);
  const after = await crop();
  const changedPixels = await page.evaluate(
    async (images) => {
      const data = await Promise.all(
        images.map(async (source) => {
          const image = new Image();
          image.src = 'data:image/png;base64,' + source;
          await image.decode();
          const c = document.createElement('canvas'),
            ctx = c.getContext('2d');
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      let changed = 0;
      for (let i = 0; i < data[0].length; i += 4)
        if ([0, 1, 2].some((k) => Math.abs(data[0][i + k] - data[1][i + k]) > 8)) changed++;
      return changed;
    },
    [before, after],
  );
  assert.ok(changedPixels > 5, 'The warehouse roof must change at the hit point');
  const removedFromRoof = Number((await state()).carved);
  const reset = async () => {
    await page.locator('#reset').click();
    await page.waitForFunction(
      () =>
        !document.querySelector('#reset').disabled &&
        Number(document.querySelector('#stage').dataset.carved) === 0,
    );
  };
  await reset();
  await page.locator('#walk').click();
  const wait = async (fn, arg) => {
    try {
      return await page.waitForFunction(fn, arg, { timeout: 15000 });
    } catch (error) {
      const probe = await page.evaluate(() => ({
        down: proof.down,
        kinds: proof.kinds,
        freeze: proof.freeze,
        poses: proof.poses.length,
        flight: proof.flight,
      }));
      throw Error(`${error.message}\n${JSON.stringify({ state: await state(), probe, errors })}`, {
        cause: error,
      });
    }
  };
  const seconds = async (duration) => {
    const until = +(await state()).seconds + duration;
    await wait((t) => Number(document.getElementById('stage').dataset.seconds) >= t, until);
  };
  await seconds(0.9);
  const position = async () => (await state()).position.split(',').map(Number);
  const start = await position();
  await page.keyboard.down('c');
  await wait(() => Number(document.querySelector('#stage').dataset.eye) < 1.02);
  const crouched = +(await state()).eye;
  await page.keyboard.up('c');
  await wait(() => Number(document.querySelector('#stage').dataset.eye) > 1.5);
  await page.keyboard.press('Space');
  await wait(
    (y) => Number(document.querySelector('#stage').dataset.position.split(',')[1]) > y + 0.24,
    start[1],
  );
  const jumpRise = (await position())[1] - start[1];
  await wait(() => document.querySelector('#stage').dataset.grounded === '1');
  const box = await canvas.boundingBox(),
    cx = box.x + box.width / 2,
    cy = box.y + box.height / 2;
  await page.waitForFunction(() => document.pointerLockElement);
  await page.mouse.down({ button: 'right' });
  await wait(() => proof.ads > 0.95);
  await page.mouse.up({ button: 'right' });
  await wait(() => proof.ads < 0.05);
  await page.evaluate(() => (window.proof.freeze = 'ar'));
  await page.mouse.down();
  await wait(() => !!window.proof.held);
  await screenshot('01-walk-shoot-ar.png');
  await page.evaluate(() => window.proof.held());
  await wait(() => window.proof.down > 0);
  await page.mouse.up();
  assert.ok(await canvas.evaluate((node) => document.pointerLockElement === node));
  const times = await page.evaluate(() => window.proof.shotTimes);
  const roundsPerSecond = (times.length - 1) / (times.at(-1) - times[0]);
  assert.ok(Math.abs(roundsPerSecond - 12) < 0.1, '720 RPM production AR');
  const ar = await state();
  assert.ok(+ar.hits >= 3 && +ar.shots >= 3);

  await wait(() => window.proof.down === 0);
  const respawnSeconds = await page.evaluate(() => proof.respawnAt - proof.downAt);
  assert.ok(respawnSeconds > 2.7 && respawnSeconds < 3.15);
  await page.keyboard.down('a');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[0]) < 43.85);
  await page.keyboard.up('a');
  // Stop against the warehouse first, then use the same heading and controls
  // to cross both faces of its two-voxel wall.
  await page.keyboard.down('w');
  await seconds(0.55);
  const walkSpeed = +(await state()).speed;
  await page.keyboard.down('Shift');
  await seconds(0.55);
  const sprintSpeed = +(await state()).speed;
  assert.ok(sprintSpeed > walkSpeed + 0.5);
  await page.keyboard.up('Shift');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[2]) < 28.55);
  await seconds(0.3);
  const blocked = await position();
  await seconds(0.3);
  const stillBlocked = await position();
  assert.ok(blocked[2] > 28 && Math.abs(stillBlocked[2] - blocked[2]) < 0.02);
  await page.keyboard.up('w');
  await page.keyboard.down('s');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[2]) > 36);
  await page.keyboard.up('s');
  await page.keyboard.press('2');
  // Level the downward spawn view so the blast opens the wall at capsule
  // height. A low hit also digs a pit whose lip can catch the capsule.
  await page.evaluate(() =>
    document.dispatchEvent(new MouseEvent('mousemove', { movementY: -15 })),
  );
  await page.evaluate(() => {
    window.proof.poses = [];
    window.proof.flight = 0;
    window.proof.freeze = 'rpg';
  });
  await page.mouse.down();
  await page.mouse.up();
  await wait(() => !!window.proof.held);
  await screenshot('02-walk-rpg-rubble.png');
  const rpg = await state();
  await page.evaluate(() => window.proof.held());
  await seconds(0.18);
  const motion = await page.evaluate(() => ({
    poses: window.proof.poses,
    flight: window.proof.flight,
  }));
  assert.ok(motion.flight > 0 && +rpg.rubble > 0 && +rpg.rubble <= 64 && +rpg.carved >= 40);
  const first = motion.poses[0].pieces;
  assert.ok(
    motion.poses.some(
      ({ pieces }) =>
        pieces.length === first.length &&
        pieces.some(
          (p, i) =>
            Math.abs(p[1] - first[i][1]) > 0.01 &&
            Math.abs(p[4] - first[i][4]) > 0.1 &&
            p.slice(6, 10).some((q, j) => Math.abs(q - first[i][6 + j]) > 0.0001),
        ),
    ),
    'rubble translates, accelerates and rotates',
  );
  await page.keyboard.down('w');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[2]) < 26.7);
  const through = await position();
  const walkingFps = await frameRate(page);
  await page.keyboard.up('w');
  const sounds = await page.evaluate(() => window.proof.sounds);
  assert.deepEqual([...new Set(sounds.map((s) => s.cue))].sort(), [0, 1, 2, 3, 4, 5]);
  const playedFrames = await page.evaluate(() => proof.played);
  assert.ok(sounds.every((s) => s.frames > 0 && s.peak > 0.001 && playedFrames.includes(s.frames)));
  assert.ok(
    isometricFps >= 30 && walkingFps >= 30,
    'at least 30 frames per second in both projections',
  );
  await page.keyboard.press('Escape');
  assert.equal((await state()).walk, 'false');
  await page.locator('#reset').click();
  await page.waitForFunction(
    () =>
      !document.getElementById('reset').disabled &&
      document.getElementById('stage').dataset.carved === '0',
  );
  await page.locator('#audio').click();
  assert.equal(await page.locator('#audio').getAttribute('aria-pressed'), 'false');
  await page.locator('#audio').click();
  assert.equal(await page.locator('#audio').getAttribute('aria-pressed'), 'true');
  // Browsers and embedded frames may decline pointer lock. Turn left with a
  // drag, then keep firing at the newly sighted wall until a bullet chip opens.
  await canvas.evaluate((node) => {
    node.requestPointerLock = () => Promise.reject(new Error('unavailable'));
  });
  await page.locator('#walk').click();
  await seconds(0.9);
  await page.mouse.move(cx, cy);
  await wait(
    () =>
      document.querySelector('#sight').getClientRects().length === 1 &&
      getComputedStyle(document.querySelector('#model')).cursor === 'none',
  );
  await page.mouse.down();
  await page.mouse.move(cx - 75, cy, { steps: 5 });
  await wait(() => Number(document.querySelector('#stage').dataset.carved) > 0);
  await page.mouse.up();
  const chipped = +(await state()).carved;
  assert.ok(chipped > 0 && chipped < 25);
  await page.locator('#audio').hover();
  await wait(() => document.querySelector('#sight').getClientRects().length === 0);
  assert.notEqual(await page.locator('#audio').evaluate((n) => getComputedStyle(n).cursor), 'none');
  assert.equal(await page.evaluate(() => document.pointerLockElement), null);
  await reset();
  await page.locator('#walk').click();
  await seconds(0.9);
  await page.keyboard.down('d');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[0]) > 63);
  await page.keyboard.up('d');
  await page.keyboard.down('s');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[2]) > 50);
  await page.keyboard.up('s');
  const ramp = (await position())[1] - start[1];
  assert.ok(ramp > 1.3, 'capsule must climb consecutive half-metre ramp steps');
  await page.keyboard.press('Escape');
  await page.locator('#slice').fill('3');
  assert.equal(await page.locator('#slice').getAttribute('aria-valuetext'), 'VOIDS');
  assert.equal(await page.locator('#formation use').count(), 254);
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const graphics = await canvas.evaluate((node) => {
    const gl = node.getContext('webgl2'),
      info = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      error: gl.getError(),
    };
  });
  assert.equal(graphics.error, 0);
  assert.deepEqual(errors, []);
  for (const [route, type] of Object.entries({
    '/': 'text/html; charset=utf-8',
    '/status.json': 'application/json',
    '/demo/app.js': 'application/javascript',
    '/demo/ramshoot_demo.wasm': 'application/wasm',
    '/demo/rigs.wasm': 'application/wasm',
    '/demo/theme.ogg': 'audio/ogg',
  }))
    assert.deepEqual(routes[route], [200, type]);
  console.log(
    JSON.stringify(
      {
        routes,
        graphics,
        errors,
        removedFromRoof,
        changedPixels,
        jumpRise,
        crouched,
        ramp,
        chipped,
        walkSpeed,
        sprintSpeed,
        respawnSeconds,
        roundsPerSecond,
        blocked,
        through,
        shots: +ar.shots,
        hits: +ar.hits,
        carved: +rpg.carved,
        activeRubble: +rpg.rubble,
        rocketFlightTicks: motion.flight,
        rubbleSamples: motion.poses.length,
        sounds,
        isometricFps,
        walkingFps,
      },
      null,
      2,
    ),
  );
}

async function verifyPlayground(page, url, directory) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await page.goto(url);
  const stage = page.locator('#stage'),
    canvas = page.locator('#model');
  await page.waitForFunction(() => document.querySelector('#stage').dataset.ready);
  await page.waitForFunction(() => document.querySelector('#wake').dataset.online === 'true');
  await page.screenshot({ path: path.join(directory, 'after-desktop.png'), fullPage: true });
  const mobile = await page
    .context()
    .browser()
    .newPage({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      deviceScaleFactor: 2,
      isMobile: true,
    });
  mobile.on('pageerror', (e) => errors.push(e.message));
  mobile.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await mobile.goto(url);
  await mobile.waitForFunction(
    () =>
      document.querySelector('#stage').dataset.ready &&
      document.querySelector('#wake').dataset.online === 'true',
  );
  await mobile.screenshot({
    path: path.join(directory, 'after-mobile.png'),
    fullPage: true,
    scale: 'css',
  });
  assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await mobile.locator('#walk').tap();
  assert.ok(await mobile.locator('#touchpad').isVisible());
  assert.equal(await mobile.locator('#sight').isVisible(), true);
  await mobile.locator('#walk').tap();
  assert.equal(await mobile.locator('#sight').isVisible(), false);
  await mobile.locator('#full').tap();
  await mobile.waitForFunction(() => {
    const canvas = document.querySelector('#model');
    return (
      document.fullscreenElement &&
      canvas.width === innerWidth * devicePixelRatio &&
      canvas.height === innerHeight * devicePixelRatio
    );
  });
  await mobile.locator('#full').tap();
  await mobile.waitForFunction(() => !document.fullscreenElement);
  await mobile.close();
  const checkpoint = async (label, locked, aiming, walking) => {
    const result = await page.evaluate(() => {
      const canvas = document.querySelector('#model'),
        stage = document.querySelector('#stage');
      return {
        locked: document.pointerLockElement === canvas,
        visible: [...stage.querySelectorAll('#sight')].filter((n) => n.getClientRects().length)
          .length,
        walk: stage.dataset.walk === 'true',
        cursor: getComputedStyle(canvas).cursor,
      };
    });
    assert.deepEqual(
      result,
      { locked, visible: Number(aiming), walk: walking, cursor: walking ? 'none' : 'crosshair' },
      label,
    );
  };
  async function utilities() {
    const rect = await canvas.boundingBox();
    for (const id of ['audio', 'full', 'reset']) {
      const button = page.locator('#' + id),
        b = await button.boundingBox();
      assert.ok(
        b.x > rect.x + rect.width / 2 &&
          b.x + b.width <= rect.x + rect.width &&
          b.y >= rect.y &&
          b.y + b.height < rect.y + rect.height / 2,
        id + ' top right',
      );
      assert.ok(await button.getAttribute('title'));
    }
  }
  await utilities();
  await checkpoint('model', false, false, false);
  const audio = page.locator('#audio');
  await audio.click();
  assert.equal(await audio.getAttribute('aria-pressed'), 'true');
  await audio.click();
  assert.equal(await audio.getAttribute('aria-pressed'), 'false');
  const pin = await page.locator('[data-key="A3"]').boundingBox();
  await page.mouse.click(pin.x + pin.width / 2, pin.y + pin.height + 16);
  await page.waitForFunction(() => +document.querySelector('#stage').dataset.carved > 0);
  // Sample the handoff within the join gesture, before Chromium grants the real lock.
  await canvas.evaluate((canvas) => {
    const lock = canvas.requestPointerLock.bind(canvas);
    canvas.requestPointerLock = function () {
      window.joinCursor = getComputedStyle(document.querySelector('#walk')).cursor;
      window.joinSights = document.querySelector('#sight').getClientRects().length;
      return lock();
    };
  });
  const join = async () => {
    await page.locator('#walk').click();
    await page.waitForFunction(
      () =>
        document.pointerLockElement === document.querySelector('#model') &&
        document.querySelector('#stage').dataset.pending === 'false',
    );
    await checkpoint('locked', true, true, true);
  };
  await join();
  assert.deepEqual(await page.evaluate(() => [window.joinCursor, window.joinSights]), ['none', 0]);
  const ammo = page.locator('#ammo');
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '30 / 30');
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '29 / 30');
  const carved = await stage.getAttribute('data-carved');
  // Dispatch cancelable shortcut events without instructing the browser to navigate away.
  await page.evaluate(() => {
    const canvas = document.querySelector('#model');
    for (const flag of ['ctrlKey', 'metaKey', 'altKey']) {
      if (
        !canvas.dispatchEvent(
          new KeyboardEvent('keydown', {
            code: 'KeyR',
            [flag]: true,
            bubbles: true,
            cancelable: true,
          }),
        )
      )
        throw Error(flag + '+R was consumed');
    }
    const input = document.createElement('input');
    document.body.append(input);
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyR', bubbles: true }));
    input.remove();
    canvas.focus();
  });
  await page.waitForFunction(
    (t) => +document.querySelector('#stage').dataset.seconds > t + 0.15,
    +(await stage.getAttribute('data-seconds')),
  );
  assert.equal(await ammo.textContent(), '29 / 30');
  await page.keyboard.press('r');
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === 'RELOADING…');
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '30 / 30');
  assert.equal(await stage.getAttribute('data-shots'), '1');
  assert.equal(await stage.getAttribute('data-carved'), carved);
  await page.keyboard.press('2');
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '1 / 1');
  await page.mouse.down();
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === 'RELOADING…');
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '1 / 1');
  assert.equal(await stage.getAttribute('data-shots'), '2');
  await page.keyboard.press('1');
  await page.evaluate(() =>
    document.dispatchEvent(new MouseEvent('mousemove', { movementX: 650, movementY: -100 })),
  );
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '30 / 30');
  await page.screenshot({ path: path.join(directory, 'after-walk-sky.png') });
  await page.keyboard.press('f');
  await page.waitForFunction(
    () =>
      document.fullscreenElement === document.querySelector('#stage') &&
      document.querySelector('#model').width === innerWidth &&
      document.querySelector('#model').height === innerHeight,
  );
  await checkpoint('fullscreen', true, true, true);
  await utilities();
  const fullscreenFps = await frameRate(page);
  assert.ok(fullscreenFps >= 55, 'fullscreen presentation rate: ' + fullscreenFps);
  const screenshot = await page.screenshot({ path: path.join(directory, 'after-fullscreen.png') });
  const sky = await page.evaluate(async (data) => {
    const img = new Image();
    img.src = 'data:image/png;base64,' + data;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, c.width, c.height).data;
    const at = (x, y) =>
      Array.from(pixels.subarray(4 * (y * c.width + x), 4 * (y * c.width + x) + 3));
    const sample = (x, y) => at(Math.floor(x * c.width), Math.floor(y * c.height));
    let cloud = 0,
      clear = 0;
    for (let y = Math.floor(0.08 * c.height); y < 0.34 * c.height; y += 4)
      for (let x = Math.floor(0.05 * c.width); x < 0.95 * c.width; x += 4) {
        const [r, g, b] = at(x, y);
        if (r > 150 && g > 160 && b > 160 && b - r < 55) cloud++;
        if (b - r > 90 && g > r + 35) clear++;
      }
    return { upper: sample(0.5, 0.12), horizon: sample(0.5, 0.65), cloud, clear };
  }, screenshot.toString('base64'));
  assert.ok(
    sky.upper[2] > sky.upper[0] + 95 &&
      sky.horizon[0] > sky.upper[0] + 75 &&
      sky.horizon[2] > 200 &&
      sky.cloud > 100 &&
      sky.clear > 500,
    JSON.stringify(sky),
  );
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.fullscreenElement && !document.pointerLockElement);
  await checkpoint('Escape', false, false, false);
  await page.locator('#full').click();
  await page.waitForFunction(() => document.fullscreenElement);
  await join();
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForFunction(() => !document.fullscreenElement && !document.pointerLockElement);
  await checkpoint('browser unlock first', false, false, false);
  await page.locator('#full').click();
  await join();
  await page.evaluate(() => document.exitFullscreen());
  await page.waitForFunction(() => !document.fullscreenElement && !document.pointerLockElement);
  await checkpoint('browser fullscreen exit first', false, false, false);
  await join();
  await page.mouse.down();
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === 'RELOADING…');
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector('#ammo').textContent === '30 / 30');
  assert.equal(await stage.getAttribute('data-shots'), '32');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.waitForFunction(() => !document.pointerLockElement);
  await checkpoint('blur', false, false, false);
  await page.locator('#reset').click();
  await page.waitForFunction(
    () =>
      !document.querySelector('#reset').disabled &&
      document.querySelector('#stage').dataset.carved === '0',
  );
  assert.equal(await canvas.evaluate((c) => c.getContext('webgl2').getError()), 0);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      fullscreenFps,
      sky,
      reload: 'AR manual and empty, RPG empty',
      cursor: 'join, lock, blur, both exit orders',
      errors,
    }),
  );
}

(async () => {
  const [url = 'http://127.0.0.1:8080', directory = '/tmp/ramshoot-web-14015'] =
    process.argv.slice(2);
  await fs.mkdir(directory, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const profilePage = await browser.newPage({
      viewport: { width: 1440, height: 900 },
    });
    await profileBlasts(profilePage, url, directory);
    await profilePage.close();
    if (process.env.PROFILE_ONLY) return;
    const viewport = { width: 1440, height: 900 };
    const playground = await browser.newPage({ viewport });
    await verifyPlayground(playground, url, directory);
    await playground.close();
    await verify(await browser.newPage({ viewport }), url, directory);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
