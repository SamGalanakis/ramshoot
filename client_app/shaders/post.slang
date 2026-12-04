// Ramshoot Industrial Works — Video Post Pass (Fullscreen Triangle).
//
// Upscales the scene target to the output with the linear-clamp sampler and applies the
// player's brightness as a display gamma, before the HUD draws. stream_a_id names the scene
// texture, param0 the sampler and param1 the f32 bits of 1 / brightness. Encoded black and
// white stay fixed; brightness 1 leaves every texel as sampled.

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
    return float4(srgb_decode(e), 1.0);
}
