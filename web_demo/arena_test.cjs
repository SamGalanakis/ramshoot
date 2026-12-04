// Run against a local server_app served under its allowed HTTPS origin.
// CHROMIUM may select a Chromium launcher with a loopback host mapping.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

function observe() {
  const log = (window.arenaProof = { packets: [], draws: [], meshes: new Map(), pans: 0 });
  const GL = WebGL2RenderingContext.prototype;
  const uniform = GL.uniform1i,
    draw = GL.drawElements,
    locate = GL.getUniformLocation;
  const numbers = new WeakSet();
  let active;
  GL.getUniformLocation = function (program, name) {
    const loc = locate.call(this, program, name);
    if (loc && name === 'number') numbers.add(loc);
    return loc;
  };
  GL.uniform1i = function (loc, value) {
    active = loc && numbers.has(loc) ? value : 0;
    return uniform.call(this, loc, value);
  };
  GL.drawElements = function (...args) {
    if (active && log.draws.length < 40000)
      log.draws.push({
        id: active,
        walk: document.querySelector('#stage').dataset.walk,
        indices: args[1],
      });
    active = 0;
    return draw.apply(this, args);
  };
  const panner = AudioContext.prototype.createStereoPanner;
  AudioContext.prototype.createStereoPanner = function () {
    log.pans++;
    return panner.call(this);
  };
  log.fixtureSocket = WebSocket;
  log.stateTimes = [[], []];
  window.WebSocket = class extends WebSocket {
    send(text) {
      const packet = JSON.parse(text);
      if (packet.t === 'state') log.stateTimes[packet.m].push(performance.now());
      return super.send(text);
    }
    constructor(...args) {
      super(...args);
      log.socket = this;
      this.addEventListener('message', ({ data }) => {
        const p = JSON.parse(data);
        if (p.t === 'snap') log.snap = p;
        else log.packets.push({ ...p, at: performance.now() });
      });
    }
  };
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', ({ data }) => {
        for (const [id, bytes] of data.meshes || []) {
          let hash = 2166136261;
          for (const b of bytes) hash = Math.imul(hash ^ b, 16777619);
          log.meshes.set(id, hash);
        }
      });
    }
  };
}

(async () => {
  const [url, directory] = process.argv.slice(2);
  assert.ok(url && directory, 'supply server URL and screenshot directory');
  await fs.mkdir(directory, { recursive: true });
  const errors = [];
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || undefined,
    chromiumSandbox: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  const page = async (label, address = url) => {
    const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    tab.on('pageerror', (err) => errors.push(label + ': ' + err.message));
    tab.on('console', (m) => {
      if (m.type() === 'error') errors.push(label + ': ' + m.text());
    });
    await tab.addInitScript(observe);
    await tab.goto(address);
    await tab.waitForFunction(
      () => document.querySelector('#stage').dataset.ready && arenaProof.snap,
    );
    return tab;
  };
  const carved = (p) => p.locator('#carved').evaluate((n) => +n.value);
  const position = (p) =>
    p.locator('#stage').evaluate((n) => n.dataset.position.split(',').map(Number));
  const meshes = (p) =>
    p.evaluate(() => Array.from({ length: 128 }, (_, i) => arenaProof.meshes.get(i)));
  async function walk(p) {
    await p.locator('#walk').click();
    await p.waitForFunction(() => !!document.pointerLockElement);
  }
  async function aim(p, yaw, pitch) {
    const me = await p.evaluate(() => {
      const id = arenaProof.packets.find((p) => p.t === 'welcome').id;
      return arenaProof.snap.players.find((p) => p.id === id);
    });
    await p.evaluate(
      ([dx, dy]) =>
        document.dispatchEvent(new MouseEvent('mousemove', { movementX: dx, movementY: dy })),
      [(me.yaw - yaw) / 0.003, (me.pitch - pitch) / 0.003],
    );
  }
  try {
    const a = await page('A'),
      b = await page('B');
    for (const p of [a, b])
      await p.waitForFunction(
        () => document.querySelector('#arena-label').textContent === 'ARENA-01 · 2 / 30',
      );
    await b.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await b.locator('#invite').click();
    assert.equal(
      await b.evaluate(() => navigator.clipboard.readText()),
      new URL('/?room=ARENA-01', url).href,
    );
    await b.locator('#audio').click();
    await walk(a);
    await a.keyboard.down('a');
    await a.waitForFunction(
      () => +document.querySelector('#stage').dataset.position.split(',')[0] < 44,
    );
    await a.keyboard.up('a');
    await a.keyboard.down('w');
    await a.waitForFunction(
      () => +document.querySelector('#stage').dataset.position.split(',')[2] < 37,
    );
    await a.keyboard.up('w');
    await a.mouse.down();
    await a.mouse.up();
    await b.waitForFunction(() => arenaProof.packets.some((p) => p.t === 'fire' && p.w === 0));
    await a.keyboard.press('2');
    await aim(a, Math.PI, 0);
    await a.mouse.down();
    await a.mouse.up();
    await b.waitForFunction(
      () =>
        +document.querySelector('#carved').value > 0 &&
        arenaProof.packets.some((p) => p.t === 'blast' && p.w === 1) &&
        arenaProof.draws.some((d) => d.id === 1 && d.walk === 'false'),
    );
    await a.waitForFunction(() => +document.querySelector('#carved').value > 0);
    const crater = await carved(a);
    assert.equal(await carved(b), crater);
    assert.ok(crater >= 40);
    await b.waitForFunction(() => +document.querySelector('#stage').dataset.rubble > 0);
    await b.locator('#reset').click();
    assert.equal(await carved(b), crater);
    await walk(b);
    await b.waitForFunction(
      () =>
        arenaProof.draws.some((d) => d.id === 1 && d.walk === 'true') &&
        arenaProof.snap.players.every((p) => p.m === 1),
    );
    const [ax, ay, az] = await position(a),
      [bx, by, bz] = await position(b);
    const yaw = Math.atan2(ax - bx, az - bz);
    const pitch = Math.atan2(ay + 1.15 - by - 1.55, Math.hypot(ax - bx, az - bz));
    await aim(b, yaw, pitch);
    await b.locator('#maps').evaluate((n) => n.scrollIntoView({ block: 'center' }));
    await b.waitForFunction((y) => Math.abs(arenaProof.snap.players[1].yaw - y) < 0.01, yaw);
    await b.keyboard.press('f');
    await b.waitForFunction(
      () =>
        document.fullscreenElement === document.querySelector('#stage') &&
        document.querySelector('#model').width === innerWidth,
    );
    // Let the isometric-to-first-person camera transition reach its endpoint.
    await b.evaluate(
      () =>
        new Promise((resolve) => {
          const after = performance.now() + 1300;
          function frame(now) {
            if (now >= after) resolve();
            else requestAnimationFrame(frame);
          }
          requestAnimationFrame(frame);
        }),
    );
    await b.screenshot({ path: path.join(directory, '01-multiplayer-2tab.png') });
    const badgeVisible = await b.locator('#arena-label').evaluate((n) => {
      const r = n.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === n;
    });
    assert.ok(badgeVisible, 'room badge visible in fullscreen');
    assert.deepEqual(await meshes(a), await meshes(b));
    await b.mouse.down();
    await b.mouse.up();
    await a.waitForFunction(() => document.querySelector('#stage').dataset.down === 'true');
    await b.waitForFunction(
      () =>
        arenaProof.packets.some((p) => p.t === 'hit' && p.attacker === 2 && p.target === 1) &&
        document.querySelector('#hits').value === '1',
    );
    await a.waitForFunction(
      () =>
        document.querySelector('#stage').dataset.down === 'false' &&
        +document.querySelector('#stage').dataset.position.split(',')[2] < 9,
    );
    const received = await b.evaluate(() => arenaProof.packets);
    const respawnMs = await a.evaluate(
      () => performance.now() - arenaProof.packets.find((p) => p.t === 'hit').at,
    );
    assert.ok(respawnMs >= 2950 && respawnMs < 3500, String(respawnMs));
    // Both seats submit overlapping edits. The hub's order includes the sender's own edit.
    await Promise.all(
      [a, b].map((p, i) =>
        p.evaluate((offset) => {
          const { vx, vy, vz } = arenaProof.packets.find((p) => p.t === 'blast');
          arenaProof.socket.send(
            JSON.stringify({ t: 'blast', vx: vx + offset, vy, vz, r: 5, w: 1 }),
          );
        }, i === 0 ? -3 : 3),
      ),
    );
    for (const p of [a, b]) {
      await p.waitForFunction(
        () =>
          +document.querySelector('#stage').dataset.impacts === 3 &&
          arenaProof.packets.filter((event) => event.t === 'blast').length === 3,
      );
    }
    const confirmed = (p) =>
      p.evaluate(() =>
        arenaProof.packets
          .filter((event) => event.t === 'blast')
          .map(({ seq, id, vx, vy, vz, r, w }) => ({ seq, id, vx, vy, vz, r, w })),
      );
    const accepted = await confirmed(a);
    assert.deepEqual(accepted.map((event) => event.seq), [1, 2, 3]);
    assert.deepEqual(accepted.map((event) => event.id).slice(1).sort(), [1, 2]);
    assert.deepEqual(await confirmed(b), accepted);
    const replayCarved = await carved(a);
    assert.ok(replayCarved > crater);
    assert.equal(await carved(b), replayCarved);
    // Reconnect while the other seat retains the room. A fresh worker must
    // reproduce the rubble and all 128 chunk meshes from the welcome history.
    await b.evaluate(() => arenaProof.socket.close());
    await b.waitForFunction(() => arenaProof.packets.filter((p) => p.t === 'welcome').length === 2);
    await b.waitForFunction((n) => +document.querySelector('#carved').value === n, replayCarved);
    const expected = await meshes(a);
    await b.waitForFunction(
      (chunks) => chunks.every((hash, i) => hash === arenaProof.meshes.get(i)),
      expected,
    );
    const ports = await b.evaluate(() => ({
      poses: [...new Set(arenaProof.draws.map((d) => d.walk))],
      pans: arenaProof.pans,
      replay: arenaProof.packets.filter((p) => p.t === 'welcome').at(-1).blasts,
    }));
    assert.deepEqual(
      ports.replay,
      accepted.map(({ vx, vy, vz, r, w }) => ({ vx, vy, vz, r, w })),
    );
    assert.ok(ports.pans >= 2);
    const rates = await a.evaluate(() =>
      arenaProof.stateTimes.map((times) => {
        const gaps = times
          .slice(1)
          .map((t, i) => t - times[i])
          .sort((a, b) => a - b);
        return gaps[Math.floor(gaps.length / 2)];
      }),
    );
    assert.ok(rates[1] > 40 && rates[1] < 60, JSON.stringify(rates));
    await b.waitForFunction(() => arenaProof.stateTimes[0].length >= 5);
    const observerGaps = await b.evaluate(() =>
      arenaProof.stateTimes[0].slice(1).map((t, i) => t - arenaProof.stateTimes[0][i]),
    );
    assert.ok(observerGaps.some((gap) => gap >= 950 && gap < 1100));
    // Keep the two real tabs open and populate the other 28 seats through
    // normal admission. Observe a numbered WebGL draw for every remote seat.
    await b.evaluate(async () => {
      arenaProof.fixtures = [];
      for (let i = 0; i < 28; i++) {
        const ws = new arenaProof.fixtureSocket(arenaProof.socket.url);
        arenaProof.fixtures.push(ws);
        await new Promise((resolve, reject) => {
          ws.onerror = reject;
          ws.addEventListener(
            'message',
            ({ data }) => {
              const p = JSON.parse(data);
              if (p.t !== 'welcome') return reject(Error(JSON.stringify(p)));
              ws.send(
                JSON.stringify({
                  t: 'state',
                  m: 1,
                  x: 52 + (i % 7),
                  y: 4,
                  z: 42 + (i >> 2),
                  yaw: 0,
                  pitch: 0,
                  st: 0,
                  sp: 0,
                  w: 0,
                  rl: 0,
                }),
              );
              resolve();
            },
            { once: true },
          );
        });
      }
    });
    await b.waitForFunction(
      () =>
        document.querySelector('#arena-label').textContent === 'ARENA-01 · 30 / 30' &&
        new Set(arenaProof.draws.map((d) => d.id)).size === 29,
    );
    await b.evaluate(() => arenaProof.fixtures.forEach((s) => s.close()));
    const glErrors = await Promise.all(
      [a, b].map((p) => p.locator('#model').evaluate((n) => n.getContext('webgl2').getError())),
    );
    assert.deepEqual(glErrors, [0, 0]);
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify(
        {
          room: 'ARENA-01',
          online: 2,
          carved: crater,
          matchingChunks: 128,
          totalSeats: 30,
          numberedRemoteDraws: 29,
          walkStateIntervalMs: rates[1],
          blast: received.find((e) => e.t === 'blast'),
          hit: received.find((e) => e.t === 'hit'),
          respawnMs,
          ...ports,
          glErrors,
          errors,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
