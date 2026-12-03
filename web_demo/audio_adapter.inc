
pub fn render_cue(index: u32) -> Bytes {
    let mut voice = empty_sfx_voice()
    voice.cue = match index {
        0u32 => Gunshot(AssaultRifle),
        1u32 => Gunshot(RocketLauncher),
        2u32 => Explosion(RocketBlast),
        3u32 => Collapse(80u64),
        5u32 => Reload(AssaultRifle, MagIn),
        _ => Chime(ChimeHitMarker),
    }
    voice.gain = 0.8
    voice.rng = 14013u64
    let frames: u64 = result.unwrap(float.to_int(float.ceil(cue_duration(voice.cue) * 48000.0)))
    let mut stereo = alloc_zero_bytes(frames * 8u64)
    let mut mono: Bytes = list.new()
    synth_voice(mut voice, mut mono, mut stereo, false, default_reverb_env(), 1.0, 0u64, frames, frames)
    take stereo
}
