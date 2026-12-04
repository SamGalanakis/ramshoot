import { openDevice } from './miniaudio/device.js';
import { load } from './sdk/index.js';

const frames = 960;
const ringFrames = 8192;
const stereoBytes = frames * 2 * Float32Array.BYTES_PER_ELEMENT;
const talkers = 6;
const voicePacketBytes = 160;
const limits = Object.freeze({ bytes: 16_000_000n, steps: 24_000_000_000n });
const noMusic = [new Uint8Array(), new Uint8Array()];

function result(outcome) {
  if (outcome.tag === 'Returned') return outcome.value;
  const reason = outcome.error?.kind ?? outcome.reason ??
    outcome.causes?.map(cause => cause.message ?? cause.kind).join(', ');
  throw new Error(`Ramshoot audio compute ${outcome.tag} (${reason})`);
}

function level(percent) {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100)
    throw new RangeError('Invalid audio level');
  return percent;
}

function configureVoice(opus) {
  const encoder = opus.encoder('Mono');
  try {
    opus.setBitrate(encoder, 32000);
    opus.setComplexity(encoder, 8);
    opus.setFec(encoder, false);
    opus.setDtx(encoder, true);
    opus.setPacketLossPercent(encoder, 20);
    return encoder;
  } catch (error) {
    opus.destroyEncoder(encoder);
    throw error;
  }
}

// Call after the first frame or on audio intent. This loads only the mixer and playback device.
export async function openRamshootAudio({ gestureTarget = globalThis } = {}) {
  const binding = await load(await fetch(new URL('./sdk/compute.wasm', import.meta.url)));
  const machine = result(binding.open.client_audio.browser_audio_open(limits));
  let playback;
  try {
    playback = await openDevice({ mode: 'Playback', channels: 2, ringFrames, blockFrames: frames,
      gestureTarget });
    await playback.stop();
  } catch (error) {
    machine.close();
    await playback?.close();
    throw error;
  }

  let closed = false;
  let pushed = 0;
  let opusRequest;
  let micRequest;
  let mic;
  let encoder;
  let soundtrack;
  let soundtrackRequest;
  let soundtrackFailure;
  const micPCM = new Float32Array(frames * 2);
  const wirePacket = new Uint8Array(voicePacketBytes);
  const decoders = [];
  let decoderUse = 0;
  const steps = machine.step.client_audio;

  function checkOpen() {
    if (closed) throw new Error('Ramshoot audio is closed');
  }

  function codecs() {
    checkOpen();
    if (!opusRequest) {
      opusRequest = import('./opus/opus.js')
        .then(({ loadOpus }) => loadOpus(new URL('./opus/opus.wasm', import.meta.url)))
        .catch(error => {
          opusRequest = undefined;
          throw error;
        });
    }
    return opusRequest;
  }

  let opus;
  async function enableVoice() {
    opus = await codecs();
    checkOpen();
  }

  async function requestMicrophone() {
    checkOpen();
    if (mic) return mic;
    if (micRequest) return micRequest;
    micRequest = (async () => {
      const device = await openDevice({ mode: 'Capture', channels: 1, ringFrames: frames * 2,
        blockFrames: frames, gestureTarget });
      try {
        await enableVoice();
        encoder = configureVoice(opus);
        device.start();
        mic = device;
        return device;
      } catch (error) {
        await device.close();
        throw error;
      }
    })();
    try {
      return await micRequest;
    } finally {
      micRequest = undefined;
    }
  }

  function readVoicePackets(settings, ptt) {
    checkOpen();
    if (!mic) return [];
    const got = mic.pullCapture(micPCM);
    const input = new Uint8Array(micPCM.buffer, 0, got * Float32Array.BYTES_PER_ELEMENT);
    const ready = result(steps.browser_audio_capture(input, settings, ptt, limits));
    return ready.map(pcm => {
      const length = opus.encodeF32(encoder, pcm, wirePacket);
      return wirePacket.slice(0, length);
    });
  }

  function decodeVoice(packet, selected) {
    let slot = decoders.findIndex(decoder => decoder.speaker === packet.speaker);
    if (slot < 0) {
      slot = decoders.length;
      if (slot === talkers) {
        for (let i = 0; i < talkers; i++) {
          if (!selected.has(decoders[i].speaker) &&
              (slot === talkers || decoders[i].used < decoders[slot].used)) slot = i;
        }
      }
      const next = { speaker: packet.speaker, codec: opus.decoder('Mono'), pcm: new Uint8Array(frames * 4) };
      if (decoders[slot]) opus.destroyDecoder(decoders[slot].codec);
      decoders[slot] = next;
    }
    const decoder = decoders[slot];
    decoder.used = ++decoderUse;
    if (opus.decodeF32(decoder.codec, packet.bytes, decoder.pcm) !== frames) return null;
    return { slot, speaker: packet.speaker, squad: packet.squad, position: packet.position,
      occlusion: packet.occlusion, pcm: decoder.pcm };
  }

  function voicesForBlock(packets) {
    const voices = [];
    if (!opus) return voices;
    const selected = new Set();
    if (packets.length > talkers) throw new RangeError('Too many packets for one audio block');
    for (const packet of packets) {
      if (!(packet.bytes instanceof Uint8Array) || !packet.bytes.length ||
          packet.bytes.length > voicePacketBytes || !Number.isInteger(packet.speaker) ||
          packet.speaker < 0 || packet.speaker >= 254 || selected.has(packet.speaker)) continue;
      try {
        const voice = decodeVoice(packet, selected);
        if (voice) {
          voices.push(voice);
          selected.add(voice.speaker);
        }
      } catch (error) {
        if (error.kind !== 'InvalidPacket' && error.kind !== 'BufferTooSmall') throw error;
      }
    }
    return voices;
  }

  function dropSoundtrack() {
    if (!soundtrack) return;
    const { lanes } = soundtrack;
    soundtrack = undefined;
    try {
      for (const lane of lanes) opus.destroyDecoder(lane.decoder);
    } finally {
      result(steps.browser_audio_drop_soundtrack(limits));
    }
  }

  async function enableSoundtrack(url) {
    checkOpen();
    if (soundtrack) return;
    if (soundtrackRequest) return soundtrackRequest;
    soundtrackRequest = (async () => {
      const [response] = await Promise.all([fetch(url), enableVoice()]);
      if (!response.ok) throw new Error(`Could not load soundtrack (${response.status})`);
      const pack = new Uint8Array(await response.arrayBuffer());
      checkOpen();
      const end = Number(result(binding.call.client_audio.browser_audio_soundtrack_index_size(
        pack.subarray(0, 256), limits)));
      const lanes = [];
      try {
        for (let lane = 0; lane < 2; lane++)
          lanes.push({ decoder: opus.decoder('Stereo'), pcm: new Uint8Array(stereoBytes) });
        if (!result(steps.browser_audio_load_soundtrack(pack.subarray(0, end),
          BigInt(pack.length), limits))) throw new Error('Invalid soundtrack pack');
        soundtrack = { pack, lanes };
        soundtrackFailure = undefined;
      } catch (error) {
        for (const lane of lanes) opus.destroyDecoder(lane.decoder);
        throw error;
      }
    })();
    try {
      await soundtrackRequest;
    } catch (error) {
      soundtrackFailure = error;
      throw error;
    } finally {
      soundtrackRequest = undefined;
    }
  }

  function musicForBlock(volume) {
    if (!soundtrack) return noMusic;
    const { pack, lanes } = soundtrack;
    const operations = result(steps.browser_audio_plan_music(level(volume), limits));
    try {
      for (const operation of operations) {
        switch (operation.tag) {
          case 'MusicReset':
            opus.decoderReset(lanes[operation.value].decoder);
            break;
          case 'MusicSilence':
            lanes[operation.value].pcm.fill(0);
            break;
          case 'MusicPacket': {
            const [index, start, end] = operation.values;
            const lane = lanes[index];
            if (opus.decodeF32(lane.decoder, pack.subarray(Number(start), Number(end)), lane.pcm) !== frames)
              throw new Error('Soundtrack packet did not decode to 960 samples');
            break;
          }
          default:
            throw new Error('Unrecognized soundtrack operation');
        }
      }
      return lanes.map(lane => lane.pcm);
    } catch (error) {
      soundtrackFailure = error;
      dropSoundtrack();
      return noMusic;
    }
  }

  function render(nextBlock, output) {
    const { packets = [], music = 65, voice = 100, master = 100 } = nextBlock();
    const voiceGain = level(voice);
    const masterGain = level(master);
    const voices = voicesForBlock(packets);
    const [left, right] = musicForBlock(music);
    const pcm = result(steps.browser_audio_block(voices, left, right, voiceGain, masterGain, limits));
    if (pcm.length !== stereoBytes) throw new Error('Invalid PCM length from Ramshoot audio');
    new Uint8Array(output.buffer).set(pcm);
  }

  return {
    playback,
    enableVoice,
    enableSoundtrack,
    get soundtrackFailure() { return soundtrackFailure; },
    setScore(update) {
      checkOpen();
      result(steps.browser_audio_score(update, limits));
    },
    requestMicrophone,
    readVoicePackets,
    observe(scene) {
      checkOpen();
      if (scene.cues.length > 68 || scene.vehicles.length > 8)
        throw new RangeError('Audio scene exceeds the client event or vehicle capacity');
      return result(steps.browser_audio_observe(scene, limits));
    },
    pump(nextBlock = () => ({})) {
      checkOpen();
      const stats = playback.stats();
      let refill = Number(result(binding.call.client_audio.browser_audio_refill(
        BigInt(pushed), BigInt(stats.callback_frames_total), BigInt(stats.playback_underruns), limits)));
      const before = pushed;
      while (refill >= frames) {
        const output = playback.borrowPlayback();
        if (!output) break;
        try {
          render(nextBlock, output);
        } catch (error) {
          playback.submitPlayback(output, 0);
          throw error;
        }
        const accepted = playback.submitPlayback(output, frames);
        pushed += accepted;
        if (accepted !== frames) throw new Error('Playback ring rejected a reserved audio block');
        refill -= accepted;
      }
      return pushed - before;
    },
    async close() {
      if (closed) return;
      closed = true;
      try {
        if (soundtrack)
          for (const lane of soundtrack.lanes) opus.destroyDecoder(lane.decoder);
        if (encoder) opus.destroyEncoder(encoder);
        for (const decoder of decoders) opus.destroyDecoder(decoder.codec);
      } finally {
        try {
          machine.close();
        } finally {
          await Promise.all([playback.close(), mic?.close()]);
        }
      }
    },
  };
}
