import { openRamshootAudio } from '/audio/audio.js';
import { loadOpus } from '/audio/opus/opus.js';

const clear = { solid_voxels: 0, weighted_thickness: 0, transmission: 1, lowpass_cutoff_hz: 20000,
  occluded: false };
const origin = { x: 0, y: 0, z: 0 };
const reverb = { ray_count: 16, hits: 0, sky_escapes: 16, outdoor_openness: 1, enclosure: 0,
  mean_free_path_m: 48, early_reflection_delay_ms: 280, reverb_wet_gain: 0, decay_sec: 0.15 };

async function until(condition) {
  const end = performance.now() + 4000;
  while (!condition()) {
    if (performance.now() > end) throw new Error('Audio worklet did not advance');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
}

async function monitor(playback) {
  const { ctx } = playback;
  await ctx.audioWorklet.addModule('/ma/tap.js');
  const tap = new AudioWorkletNode(ctx, 'miniaudio-test-tap', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    processorOptions: { channels: 2, frames: 96000 },
  });
  playback.node.disconnect();
  playback.node.connect(tap);
  tap.connect(ctx.destination);
  return () => new Promise(resolve => {
    tap.port.onmessage = ({ data }) => resolve(new Float32Array(data.buf));
    tap.port.postMessage(null);
  });
}

function samples(pcm) {
  let left = 0;
  let right = 0;
  let peak = 0;
  for (let i = 0; i < pcm.length; i += 2) {
    left += pcm[i] ** 2;
    right += pcm[i + 1] ** 2;
    peak = Math.max(peak, Math.abs(pcm[i]), Math.abs(pcm[i + 1]));
  }
  return { left, right, peak };
}

async function shot(local, z, checkPermission) {
  const audio = await openRamshootAudio();
  const tap = await monitor(audio.playback);
  let denial;
  try {
    if (checkPermission) {
      try {
        await audio.requestMicrophone();
      } catch (error) {
        denial = error.kind;
      }
    }
    const event = { cue: { tag: 'Gunshot', value: { tag: 'AssaultRifle' } },
      pos_m: local ? origin : { x: 2, y: 0, z }, local, gain: 1, enemy_aimed: false,
      dealt_damage: false };
    const refused = audio.observe({ listener: { pos_m: origin, yaw_rad: 0, pitch_rad: 0,
      vel_mps: origin }, reverb, cues: [{ event, occlusion: clear }], vehicles: [], music: { tag: 'None' } });
    if (refused || audio.pump() !== 7680 || audio.pump() !== 0)
      throw new Error('Audio did not fill exactly its playback watermark');
    const before = audio.playback.stats();
    audio.playback.start();
    await until(() => audio.playback.stats().playback_underruns - before.playback_underruns >= 1024);
    const stats = audio.playback.stats();
    const pcm = await tap();
    if (pcm.length < 7680 * 2 + 1024)
      throw new Error(`Playback tap captured ${pcm.length / 2} frames, stats ${JSON.stringify(stats)}`);
    const result = { ...samples(pcm), denial, underrun: stats.playback_underruns,
      starvedPeak: samples(pcm.subarray(-1024)).peak, noOverruns: stats.playback_overruns === 0,
      returnedBlocks: audio.playback.freeBlocks() === audio.playback.slots };
    if (stats.callback_frames_total - before.callback_frames_total -
        (stats.playback_underruns - before.playback_underruns) !== 7680)
      throw new Error('The playback callback lost queued frames');
    return result;
  } finally {
    await audio.close();
  }
}

export async function playback() {
  const local = await shot(true, 0, true);
  const left = await shot(false, -4, false);
  const right = await shot(false, 4, false);
  const check = await openRamshootAudio();
  await check.close();
  let latePushRefused = false;
  try {
    check.playback.pushPlayback(new Float32Array(2));
  } catch (error) {
    latePushRefused = error.kind === 'InvalidState';
  }
  return { localLeft: local.left, localRight: local.right, denial: local.denial,
    left: left.left, right: left.right, mirroredRight: right.right, mirroredLeft: right.left,
    underrun: local.underrun, starvedPeak: local.starvedPeak, noOverruns: local.noOverruns &&
      left.noOverruns && right.noOverruns, returnedBlocks: local.returnedBlocks &&
      left.returnedBlocks && right.returnedBlocks, closed: check.playback.ctx.state === 'closed',
    latePushRefused };
}

export async function voice() {
  const audio = await openRamshootAudio();
  let mic;
  let packets;
  let closedGatePackets = 0;
  let decoded;
  let peak;
  try {
    mic = await audio.requestMicrophone();
    const queue = [];
    const settings = { mode: { tag: 'PushToTalk' }, level: 100, threshold: 4 };
    await until(() => {
      closedGatePackets += audio.readVoicePackets(settings, false).length;
      return mic.stats().callback_frames_total >= 1920;
    });
    await until(() => {
      queue.push(...audio.readVoicePackets(settings, true));
      return queue.length >= 8;
    });
    packets = queue.length;
    const opus = await loadOpus(new URL('/audio/opus/opus.wasm', location.href));
    const decoder = opus.decoder('Mono');
    try {
      decoded = opus.decodeF32(decoder, queue[0], new Float32Array(960));
    } finally {
      opus.destroyDecoder(decoder);
    }
    const tap = await monitor(audio.playback);
    audio.pump(() => ({ packets: [{ bytes: queue.shift(), speaker: 7, squad: true,
      position: { tag: 'None' }, occlusion: clear }] }));
    audio.playback.start();
    await until(() => audio.playback.stats().callback_frames_total >= 7680);
    peak = samples(await tap()).peak;
  } finally {
    await audio.close();
  }
  return { packets, closedGatePackets, decoded, peak, captureEnded: mic.tracks.every(track => track.readyState === 'ended'),
    playbackClosed: audio.playback.ctx.state === 'closed' };
}

export async function music() {
  const audio = await openRamshootAudio();
  const tap = await monitor(audio.playback);
  try {
    const noEarlyFetch = !performance.getEntriesByName(new URL('/assets/music.rsopus', location.href).href).length;
    await audio.enableSoundtrack('/assets/music.rsopus');
    if (audio.pump() !== 7680) throw new Error('Soundtrack did not prime the ring');
    audio.playback.start();
    await until(() => {
      const s = audio.playback.stats();
      return s.callback_frames_total - s.playback_underruns === 7680;
    });
    const music = samples(await tap());
    audio.setScore({ background: { tag: 'None' }, cue: { tag: 'None' }, cancel: true });
    if (audio.pump() !== 7680) throw new Error('Soundtrack fade did not prime the ring');
    await until(() => {
      const s = audio.playback.stats();
      return s.callback_frames_total - s.playback_underruns === 15360;
    });
    const pcm = await tap();
    return { ...music, noEarlyFetch, fadeTailPeak: samples(pcm.subarray(-1024)).peak,
      soundtrackFailure: audio.soundtrackFailure?.message };
  } finally {
    await audio.close();
  }
}
