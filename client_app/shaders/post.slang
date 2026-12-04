// Ramshoot Industrial Works — Video Post Pass (Fullscreen Triangle).
//
// Upscales the scene target to the output with the linear-clamp sampler, applies the
// player's brightness as a display gamma and the screen grade, before the HUD draws.
// stream_a_id names the scene texture, param0 the sampler and param1 the f32 bits of
// 1 / brightness. Encoded black and white stay fixed; brightness 1 leaves every texel as
// sampled. stream_b_id and stream_c_id carry the f32 bits of the grade strength and the
// heartbeat pulse: a downed soldier's world drains of colour, dims and closes in at the
// edges, beating with the pulse. Strength 0 leaves the frame ungraded.

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct PostVsOut {
    float4 clip_pos : SV_Position;
    float2 uv       : TEXCOORD0;
};

[shader("vertex")]
PostVsOut vs_post(uint vertex_id : SV_VertexID) {
    PostVsOut o;
    float2 pos = float2(
        (vertex_id == 1u) ? 3.0 : -1.0,
        (vertex_id == 2u) ? 3.0 : -1.0);
    o.clip_pos = float4(pos, 0.0, 1.0);
    o.uv = float2(0.5 + 0.5 * pos.x, 0.5 - 0.5 * pos.y);
    return o;
}

[shader("fragment")]
float4 fs_post(PostVsOut i) : SV_Target0 {
    float3 s = g_heap.textures[NonUniformResourceIndex(g_pc.stream_a_id)]
                   .Sample(g_heap.samplers[NonUniformResourceIndex(g_pc.param0)], i.uv).rgb;
    float gamma_inv = asfloat(g_pc.param1);
    float3 e = pow(srgb_encode(s), float3(gamma_inv, gamma_inv, gamma_inv));
    float3 c = srgb_decode(e);
    float strength = asfloat(g_pc.stream_b_id);
    if (strength > 0.0) {
        float pulse = asfloat(g_pc.stream_c_id);
        float luma = dot(c, float3(0.2126, 0.7152, 0.0722));
        c = lerp(c, float3(luma, luma, luma), 0.85 * strength);
        c *= lerp(1.0, 0.62, strength);
        float2 d = (i.uv - 0.5) * 2.0;
        float edge = smoothstep(0.35 - 0.12 * pulse, 1.3, length(d));
        float close = strength * edge * (0.78 + 0.22 * pulse);
        c = lerp(c, float3(0.045, 0.004, 0.004), close);
    }
    return float4(c, 1.0);
}
