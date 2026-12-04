// Run against the directory produced by build.sh and its pinned miniaudio checkout.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const [bundle, miniaudio] = process.argv.slice(2).map(path => resolve(path));
const { serve, launch, page } = await import(pathToFileURL(join(miniaudio, 'web/test/cdp.mjs')));
const root = fileURLToPath(new URL('.', import.meta.url));
const scratch = mkdtempSync(join(tmpdir(), 'ramshoot-audio-'));
const wav = join(scratch, 'tone.wav');
const samples = 48000;
const wave = Buffer.alloc(44 + samples * 2);
wave.write('RIFF', 0);
wave.writeUInt32LE(wave.length - 8, 4);
wave.write('WAVEfmt ', 8);
wave.writeUInt32LE(16, 16);
wave.writeUInt16LE(1, 20);
wave.writeUInt16LE(1, 22);
wave.writeUInt32LE(samples, 24);
wave.writeUInt32LE(samples * 2, 28);
wave.writeUInt16LE(2, 32);
wave.writeUInt16LE(16, 34);
wave.write('data', 36);
wave.writeUInt32LE(samples * 2, 40);
for (let i = 0; i < samples; i++)
  wave.writeInt16LE(Math.round(16383 * Math.sin(i * 2 * Math.PI * 750 / samples)), 44 + i * 2);
writeFileSync(wav, wave);

const { server, origin } = await serve({ '/audio/': bundle, '/assets/': resolve(root, '../../assets'),
  '/test/': root, '/ma/': join(miniaudio, 'web/test') });
let chrome;
try {
  chrome = await launch(['--autoplay-policy=no-user-gesture-required',
    '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${wav}`]);
  const permission = setting => chrome.browser.send('Browser.setPermission', {
    permission: { name: 'microphone' }, setting, origin,
  });
  const tab = await page(chrome.browser, `${origin}/ma/blank.html`);
  const evaluate = name => tab.evaluate(`import('/test/chrome-page.js').then(test => test.${name}())`);
  await permission('denied');
  const played = await evaluate('playback');
  console.log(chrome.version.product, JSON.stringify(played));
  assert.equal(played.denial, 'PermissionDenied');
  assert.equal(played.localLeft, played.localRight);
  assert(played.left > played.right * 1.1 && played.left > 0.001);
  assert(played.mirroredRight > played.mirroredLeft * 1.1 && played.mirroredRight > 0.001);
  assert(played.underrun > 0 && played.starvedPeak === 0);
  assert(played.closed && played.latePushRefused);
  assert(played.noOverruns && played.returnedBlocks);
  const music = await evaluate('music');
  console.log(JSON.stringify(music));
  assert(music.peak > 0.01 && music.left !== music.right && music.fadeTailPeak < music.peak * 0.0001);
  assert(music.noEarlyFetch && !music.soundtrackFailure);
  await permission('granted');
  const voice = await evaluate('voice');
  console.log(JSON.stringify(voice));
  assert(voice.closedGatePackets === 0 && voice.packets >= 6 && voice.decoded === 960 && voice.peak > 0.1);
  assert(voice.captureEnded && voice.playbackClosed);
} finally {
  if (chrome) await chrome.close();
  server.close();
  rmSync(scratch, { recursive: true, force: true });
}
