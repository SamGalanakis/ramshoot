// Run against a local server_app with Playwright available on NODE_PATH.
// node web_demo/browser_test.cjs http://127.0.0.1:8080 /tmp/ramshoot-web-14011
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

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
  await page.goto(url);
  await page.waitForFunction(() => document.getElementById('stage').dataset.ready === 'true');
  await page.waitForFunction(() => document.getElementById('wake').dataset.online === 'true');
  const state = () => page.locator('#stage').evaluate((node) => ({ ...node.dataset }));
  const screenshot = (name) => page.screenshot({ path: path.join(directory, name) });
  await screenshot('01-poster-diorama.png');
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
  await page.locator('#walk').click();
  await page.waitForTimeout(1400);
  const start = (await state()).position.split(',').map(Number);
  await page.keyboard.down('w');
  await page.waitForTimeout(220);
  await page.keyboard.up('w');
  await page.waitForFunction(
    (z) => Number(document.getElementById('stage').dataset.position.split(',')[2]) > z + 0.12,
    start[2],
  );
  await page.keyboard.press('Space');
  await page.waitForFunction(
    (y) => Number(document.getElementById('stage').dataset.position.split(',')[1]) > y + 0.15,
    start[1],
  );
  await page.waitForTimeout(950);
  const rect = await canvas.boundingBox();
  await page.mouse.click(rect.x + rect.width * 0.5, rect.y + rect.height * 0.5);
  await page.waitForFunction(
    (n) => Number(document.getElementById('stage').dataset.carved) > n,
    removedFromRoof,
  );
  await screenshot('02-poster-walkable.png');
  const removedInWalk = Number((await state()).carved) - removedFromRoof;
  await page.keyboard.down('d');
  const walkingFps = await frameRate(page);
  await page.keyboard.up('d');
  await page.keyboard.press('Escape');
  assert.equal((await state()).walk, 'false');
  await page.keyboard.press('r');
  await page.waitForFunction(
    () =>
      !document.getElementById('reset').disabled &&
      document.getElementById('stage').dataset.carved === '0',
  );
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
        removedInWalk,
        isometricFps,
        walkingFps,
      },
      null,
      2,
    ),
  );
}

(async () => {
  const [url = 'http://127.0.0.1:8080', directory = '/tmp/ramshoot-web-14011'] =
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
