// Ramshoot Industrial Works — sRGB-aware UI Fragment Shader (exact upstream ui_im.slang ABI).
// Decodes sRGB vertex/texture colors to linear RGB before writing to RGBA8_SRGB / BGRA8_SRGB
// targets so Swiss poster ink (#1C1F24) and accents match identically on headless and windowed.

import common;
import game_common;

struct UiPush {
    uint  vertex_buf_id;
    uint  texture_id;
    uint  sampler_id;
    float inv_screen_w;
    float inv_screen_h;
};

[[vk::push_constant]]
ConstantBuffer<UiPush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct UiVsOut {
    float4 pos                     : SV_Position;
    float2 uv                      : TEXCOORD0;
    float4 color                   : COLOR0;
    nointerpolation uint  mode     : TEXCOORD1;
    nointerpolation float px_range : TEXCOORD2;
    // Ring parameters (mode 3, ui_im.draw.ring) after the original four varyings, as gfx's vs_ui
    // writes them, so every location matches its vertex output.
    nointerpolation float4 ring_inner_color : RING0;
    nointerpolation float4 ring_outer_color : RING1;
    nointerpolation float2 ring_radii       : RING2;
};

[shader("fragment")]
float4 fs_ui_srgb(UiVsOut i) : SV_Target0 {
    float4 s = g_heap.textures[NonUniformResourceIndex(g_pc.texture_id)]
                   .Sample(g_heap.samplers[NonUniformResourceIndex(g_pc.sampler_id)], i.uv);
    if (i.mode == 3u) {
        float4 ring = ui_ring(i.uv, i.ring_inner_color, i.ring_outer_color, i.ring_radii);
        return float4(srgb_decode(ring.rgb), ring.a);
    }
    float3 c_lin = srgb_decode(i.color.rgb);
    if (i.mode != 1u) {
        return float4(c_lin * srgb_decode(s.rgb), i.color.a * s.a);
    }
    float w = 0.5 / max(i.px_range, 1.0);
    float alpha = smoothstep(0.5 - w, 0.5 + w, s.r);
    return float4(c_lin, i.color.a * alpha);
}
