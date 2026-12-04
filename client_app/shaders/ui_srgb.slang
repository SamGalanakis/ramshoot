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
};

// Bitmap glyphs sample their atlas texel's centre. With a linear sampler, the last pixel column
// of a whole-scale glyph would otherwise blend in the first column of the next atlas cell.
static const uint UI_MODE_BITMAP_TEXT = 2u;

[shader("fragment")]
float4 fs_ui_srgb(UiVsOut i) : SV_Target0 {
    float2 uv = i.uv;
    if (i.mode == UI_MODE_BITMAP_TEXT) {
        uint w, h;
        g_heap.textures[NonUniformResourceIndex(g_pc.texture_id)].GetDimensions(w, h);
        float2 size = float2(float(w), float(h));
        uv = (floor(uv * size) + 0.5) / size;
    }
    float4 s = g_heap.textures[NonUniformResourceIndex(g_pc.texture_id)]
                   .Sample(g_heap.samplers[NonUniformResourceIndex(g_pc.sampler_id)], uv);
    float3 c_lin = srgb_decode(i.color.rgb);
    if (i.mode != 1u) {
        return float4(c_lin * srgb_decode(s.rgb), i.color.a * s.a);
    }
    float w = 0.5 / max(i.px_range, 1.0);
    float alpha = smoothstep(0.5 - w, 0.5 + w, s.r);
    return float4(c_lin, i.color.a * alpha);
}
