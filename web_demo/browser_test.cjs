// Run against a local server_app with Playwright available on NODE_PATH.
// node web_demo/browser_test.cjs http://127.0.0.1:8080 /tmp/ramshoot-web-14013b
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

// Observe the same codec results the renderer consumes. Capture an animation
// frame after it is drawn so screenshot latency cannot miss a 55 ms flash.
function instrument() {
  const proof = (window.proof = {
    down: 0,
    poses: [],
    sounds: [],
    shotTimes: [],
    flight: 0,
    kinds: [],
    freeze: null,
    held: null,
  });
  const instantiate = WebAssembly.instantiateStreaming.bind(WebAssembly);
  WebAssembly.instantiateStreaming = async (...args) => {
    const { module, instance } = await instantiate(...args);
    const entries = JSON.parse(
      new TextDecoder().decode(WebAssembly.Module.customSections(module, 'hirsel.compute.v2')[0]),
    ).descriptor.entries;
    const names = new Map(entries.map((row) => [row.id, row.path.at(-1)]));
    const e = instance.exports,
      exports = { ...e };
    let name, cue;
    exports.hc_begin = (id, ...args) => {
      name = names.get(id);
      return e.hc_begin(id, ...args);
    };
    exports.hc_run = () => {
      const ctl = new Uint32Array(e.memory.buffer, e.hc_control(), 10);
      if (name === 'sound') cue = new DataView(e.memory.buffer, ctl[2], 4).getUint32(0, true);
      const status = e.hc_run();
      if (status) return status;
      const v = new DataView(e.memory.buffer, ctl[4], ctl[5]);
      if (name === 'init') {
        proof.shotTimes = [];
        proof.blasts = 0;
        proof.blastTime = 0;
      }
      if (name === 'tick') {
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
        proof.down = Array.from({ length: n }, (_, i) => v.getUint32(48 + i * 20, true)).reduce(
          (a, b) => a + b,
          0,
        );
        const off = 32 + n * 20,
          count = v.getUint32(off, true);
        if (count > 0 && proof.poses.length < 1500) {
          const pose = Array.from({ length: 10 }, (_, i) => v.getFloat32(off + 4 + i * 4, true));
          proof.poses.push([t, ...pose]);
        }
      }
      if (name === 'effects') {
        proof.kinds = Array.from({ length: v.getUint32(0, true) }, (_, i) =>
          v.getUint32(4 + i * 40 + 20, true),
        );
      }
      if (name === 'sound') {
        const floats = new Float32Array(e.memory.buffer, ctl[4] + 4, (ctl[5] - 4) / 4);
        proof.sounds.push({
          cue,
          frames: floats.length / 2,
          peak: floats.reduce((a, x) => Math.max(a, Math.abs(x)), 0),
        });
      }
      return status;
    };
    return { module, instance: { exports } };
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
    await page.keyboard.press('r');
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
  await page.mouse.move(cx, cy);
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
  const downAt = +ar.seconds;
  await wait(() => window.proof.down === 0);
  const respawnSeconds = +(await state()).seconds - downAt;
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
  const first = motion.poses[0];
  assert.ok(
    motion.poses.some(
      (p) =>
        Math.abs(p[2] - first[2]) > 0.01 &&
        Math.abs(p[5] - first[5]) > 0.1 &&
        p.slice(7, 11).some((q, i) => Math.abs(q - first[7 + i]) > 0.0001),
    ),
    'rubble translates, accelerates and rotates',
  );
  await page.keyboard.down('w');
  await wait(() => Number(document.querySelector('#stage').dataset.position.split(',')[2]) < 26.7);
  const through = await position();
  const walkingFps = await frameRate(page);
  await page.keyboard.up('w');
  const sounds = await page.evaluate(() => window.proof.sounds);
  assert.deepEqual([...new Set(sounds.map((s) => s.cue))].sort(), [0, 1, 2, 3, 4]);
  assert.ok(sounds.every((s) => s.frames > 0 && s.peak > 0.001));
  assert.ok(
    isometricFps >= 30 && walkingFps >= 30,
    'at least 30 frames per second in both projections',
  );
  await page.keyboard.press('Escape');
  assert.equal((await state()).walk, 'false');
  await page.keyboard.press('r');
  await page.waitForFunction(
    () =>
      !document.getElementById('reset').disabled &&
      document.getElementById('stage').dataset.carved === '0',
  );
  await page.locator('#audio').click();
  assert.equal(await page.locator('#audio').getAttribute('aria-pressed'), 'false');
  await page.locator('#audio').click();
  assert.equal(await page.locator('#audio').getAttribute('aria-pressed'), 'true');
  await page.locator('#walk').click();
  await seconds(0.9);
  // Browsers and embedded frames may decline pointer lock. Turn left with a
  // drag, then keep firing at the newly sighted wall until a bullet chip opens.
  await canvas.evaluate((node) => {
    node.requestPointerLock = () => Promise.reject(new Error('unavailable'));
  });
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 75, cy, { steps: 5 });
  await wait(() => Number(document.querySelector('#stage').dataset.carved) > 0);
  await page.mouse.up();
  const chipped = +(await state()).carved;
  assert.ok(chipped > 0 && chipped < 25);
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

(async () => {
  const [url = 'http://127.0.0.1:8080', directory = '/tmp/ramshoot-web-14013b'] =
    process.argv.slice(2);
  await fs.mkdir(directory, { recursive: true });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    await verify(await browser.newPage({ viewport: { width: 1440, height: 900 } }), url, directory);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
