import { openDevice } from './miniaudio/device.js';
import { load } from './sdk/index.js';

const frames = 960;
const ringFrames = 8192;
const stereoBytes = frames * 2 * Float32Array.BYTES_PER_ELEMENT;
const talkers = 6;
const voicePacketBytes = 160;
const limits = Object.freeze({ bytes: 16_000_000n, steps: 24_000_000_000n });
const silence = new Uint8Array(stereoBytes);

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
  let captured = 0;
  const micPCM = new Float32Array(frames);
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

  function readVoicePacket() {
    checkOpen();
    if (!mic) return null;
    captured += mic.pullCapture(micPCM.subarray(captured));
    if (captured !== frames) return null;
    captured = 0;
    const length = opus.encodeF32(encoder, micPCM, wirePacket);
    return wirePacket.slice(0, length);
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

  function render(nextBlock, output) {
    const { packets = [], music = silence, voice = 100, master = 100 } = nextBlock();
    if (!(music instanceof Uint8Array) || music.length !== stereoBytes)
      throw new RangeError('The music bus requires 960 interleaved stereo frames');
    const pcm = result(steps.browser_audio_block(voicesForBlock(packets), music,
      level(voice), level(master), limits));
    if (pcm.length !== stereoBytes) throw new Error('Invalid PCM length from Ramshoot audio');
    new Uint8Array(output.buffer).set(pcm);
  }

  return {
    playback,
    enableVoice,
    requestMicrophone,
    readVoicePacket,
    observe(scene) {
      checkOpen();
      if (scene.cues.length > 64 || scene.vehicles.length > 8)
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
      machine.close();
      try {
        if (encoder) opus.destroyEncoder(encoder);
        for (const decoder of decoders) opus.destroyDecoder(decoder.codec);
      } finally {
        await Promise.all([playback.close(), mic?.close()]);
      }
    },
  };
}
