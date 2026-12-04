// Ramshoot Industrial Works — Sorted Translucent Window Glass.
//
// One instance per front-facing glass Quad8, sorted far to near on the CPU and drawn after the
// opaque world with alpha blending, reverse-Z depth test and no depth write:
//   - Light cool body tint (~0.31 opacity head-on) so the scene behind stays readable
//   - Schlick Fresnel reflection that rises toward grazing angles: sunlit sky on open faces,
//     a dim interior on faces under a roof (5-column enclosure openness)
//   - Subtle shadowed sun specular
// Records are 16 B: Quad8 word0, word1, camera-chunk-relative chunk voxel origin
// (x in the low and z in the high signed 16 bits), origin y.
// Zero `discard`, SV_VulkanInstanceID only, no RWTexture2D (WGSL-expressible).

import common;
import game_common;

[[vk::push_constant]]
ConstantBuffer<GamePush> g_pc;

ParameterBlock<BindlessHeap> g_heap;

struct GlassVsOut {
    float4 clip_pos : SV_Position;
    float3 p_rel    : TEXCOORD0;
    nointerpolation float3 n_geo : TEXCOORD1;
};

[shader("vertex")]
GlassVsOut vs_glass(
    uint vertex_id   : SV_VertexID,
    uint instance_id : SV_VulkanInstanceID)
{
    GlassVsOut o;
    uint4 rec = g_heap.buffers[NonUniformResourceIndex(g_pc.stream_a_id)].Load<uint4>(instance_id * 16u);
    Quad8 q;
    q.word0 = rec.x;
    q.word1 = rec.y;
    int3 origin = int3(int(rec.z << 16u) >> 16, int(rec.w), int(rec.z) >> 16);

    float3 normal;
    float ao;
    uint mat_id;
    float sky;
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    float3 world_pos = frame.map_and_fog.z * unpack_quad8_corner_inline(
        q, origin, vertex_id & 3u, normal, ao, mat_id, sky);

    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    o.clip_pos = mul(cam.view_proj, float4(world_pos, 1.0));
    o.p_rel = world_pos;
    o.n_geo = normal;
    return o;
}

[shader("fragment")]
float4 fs_glass(GlassVsOut i) : SV_Target0 {
    CameraUbo256 cam = g_heap.buffers[NonUniformResourceIndex(g_pc.camera_buf_id)].Load<CameraUbo256>(0u);
    FrameUbo160 frame = g_heap.buffers[NonUniformResourceIndex(g_pc.frame_buf_id)].Load<FrameUbo160>(0u);
    Texture2D<float4> shadow_tex = g_heap.textures[NonUniformResourceIndex(frame.tex_and_buf_ids0.x)];
    RWByteAddressBuffer roof_buf = g_heap.buffers[NonUniformResourceIndex(frame.counts_and_buf_ids1.z)];

    float3 p_rel = i.p_rel;
    float3 p_abs = p_rel + frame.origin_and_time.xyz;
    float3 N = i.n_geo;
    float3 to_eye = cam.cam_eye.xyz - p_rel;
    float dist = length(to_eye);
    float3 V = to_eye / max(dist, 1e-4);
    float3 L = frame.sun_dir_and_span.xyz;

    float ndv = saturate(abs(dot(N, V)));
    float fresnel = 0.04 + 0.96 * pow(1.0 - ndv, 5.0);
    // Transmission falls with Fresnel; what is not transmitted is body haze plus reflection.
    float transmit = 0.72 * (1.0 - fresnel);
    float alpha = 1.0 - transmit;

    float sun_vis = eval_sun_shadow(shadow_tex, frame, p_rel, N);
    float open = eval_enclosure_openness(roof_buf, p_abs, N);

    float3 refl_dir = reflect(-V, N);
    float3 sky_refl = eval_sky_gradient(float3(refl_dir.x, max(refl_dir.y, 0.02), refl_dir.z));
    float3 interior = sky_horizon_linear() * 0.16;
    float3 env = lerp(interior, sky_refl * (0.55 + 0.45 * sun_vis), open);

    // Pale cool green-blue body (#9EC2CC), lit by sky and a little direct sun.
    float3 tint = srgb_decode(float3(158.0 / 255.0, 194.0 / 255.0, 204.0 / 255.0));
    float3 haze = tint * ((0.14 + 0.22 * open) + 0.30 * sun_vis * saturate(dot(N, L)));

    float3 H = normalize(L + V);
    float3 spec = frame.sun_color_and_intensity.rgb * (0.9 * sun_vis * pow(saturate(dot(N, H)), 240.0));

    float3 premul = haze * (0.28 * (1.0 - fresnel)) + env * fresnel + spec;
    float3 rgb = apply_aerial_fog(premul / max(alpha, 1e-3), dist, frame.map_and_fog.w);
    return float4(finish_opaque_srgb(rgb, i.clip_pos.xy), alpha);
}
